import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { decompress } from "fzstd";
import type { SqlJsStatic, Database } from "sql.js";
import type { CardType } from "../core/model";

/** Scheduling of one card as far as it is carried between Anki and Cardleaf. */
export interface AnkiCard {
	/** Template index for basic cards, cloze number minus one for cloze notes. */
	ord: number;
	suspended: boolean;
	review?: { due: Date; interval: number; ease: number; reps: number; lapses: number };
}

export interface AnkiNote {
	guid: string;
	type: CardType;
	/** Levels separated by "/". */
	deck: string;
	tags: string[];
	/** HTML */
	fields: string[];
	cards: AnkiCard[];
}

export interface AnkiPackage {
	notes: AnkiNote[];
	media: Map<string, Uint8Array>;
}

const SEP = "\x1f";
const DAY = 86_400;

/* Minimal protobuf reader for the media list and notetype config of current packages. */
function protoFields(buf: Uint8Array): [number, number | Uint8Array][] {
	const out: [number, number | Uint8Array][] = [];
	let i = 0;
	const varint = () => {
		let value = 0;
		let shift = 1;
		let byte: number;
		do {
			byte = buf[i++];
			value += (byte & 127) * shift;
			shift *= 128;
		} while (byte & 128);
		return value;
	};
	while (i < buf.length) {
		const tag = varint();
		const field = Math.floor(tag / 8);
		const wire = tag % 8;
		if (wire === 0) out.push([field, varint()]);
		else if (wire === 2) {
			const length = varint();
			out.push([field, buf.subarray(i, (i += length))]);
		} else if (wire === 5) i += 4;
		else if (wire === 1) i += 8;
		else break;
	}
	return out;
}

const isZstd = (b: Uint8Array) => b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd;
const unpack = (b: Uint8Array) => (isZstd(b) ? decompress(b) : b);

function rows(db: Database, sql: string): any[][] {
	return db.exec(sql)[0]?.values ?? [];
}

export function readApkg(SQL: SqlJsStatic, bytes: Uint8Array): AnkiPackage {
	const zip = unzipSync(bytes);
	const file = zip["collection.anki21b"] ?? zip["collection.anki21"] ?? zip["collection.anki2"];
	if (!file) throw new Error("Not an Anki package: no collection found.");

	const media = new Map<string, Uint8Array>();
	if (zip.media) {
		const list = unpack(zip.media);
		let names: [string, string][];
		if (list[0] === 0x7b) names = Object.entries(JSON.parse(strFromU8(list)) as Record<string, string>);
		else {
			names = protoFields(list)
				.filter(([f]) => f === 1)
				.map(([, entry], index) => {
					const name = protoFields(entry as Uint8Array).find(([f]) => f === 1)![1] as Uint8Array;
					return [String(index), strFromU8(name)];
				});
		}
		for (const [key, name] of names) if (zip[key]) media.set(name, unpack(zip[key]));
	}

	const db = new SQL.Database(unpack(file));
	try {
		const [crt, modelsJson, decksJson] = rows(db, "SELECT crt, models, decks FROM col")[0] as [number, string, string];
		const models = new Map<number, { cloze: boolean; templates: number }>();
		const decks = new Map<number, string>();
		if (modelsJson && modelsJson !== "{}") {
			for (const m of Object.values<any>(JSON.parse(modelsJson))) models.set(Number(m.id), { cloze: m.type === 1, templates: m.tmpls.length });
			for (const d of Object.values<any>(JSON.parse(decksJson))) decks.set(Number(d.id), d.name.split("::").join("/"));
		} else {
			const count = new Map(rows(db, "SELECT ntid, count(*) FROM templates GROUP BY ntid") as [number, number][]);
			for (const [id, config] of rows(db, "SELECT id, config FROM notetypes NOT INDEXED")) {
				const kind = protoFields(config as Uint8Array).find(([f]) => f === 1)?.[1];
				models.set(Number(id), { cloze: kind === 1, templates: count.get(id as number) ?? 1 });
			}
			for (const [id, name] of rows(db, "SELECT id, name FROM decks NOT INDEXED")) {
				decks.set(Number(id), String(name).split(SEP).join("/"));
			}
		}

		const cards = new Map<number, { deck: number; card: AnkiCard }[]>();
		const cardRows = rows(db, "SELECT nid, did, ord, type, queue, due, ivl, factor, reps, lapses, odid, odue FROM cards ORDER BY nid, ord");
		for (const [nid, did, ord, type, queue, due, ivl, factor, reps, lapses, odid, odue] of cardRows as number[][]) {
			const card: AnkiCard = { ord, suspended: queue === -1 };
			const day = odid ? odue : due;
			if (type === 2 && ivl > 0) {
				card.review = { due: new Date((crt + day * DAY) * 1000), interval: ivl, ease: factor / 1000, reps, lapses };
			}
			let list = cards.get(nid);
			if (!list) cards.set(nid, (list = []));
			list.push({ deck: odid || did, card });
		}

		const notes: AnkiNote[] = [];
		for (const [id, guid, mid, tags, flds] of rows(db, "SELECT id, guid, mid, tags, flds FROM notes ORDER BY id")) {
			const model = models.get(Number(mid));
			const own = cards.get(id as number);
			if (!own) continue;
			const fields = String(flds).split(SEP);
			const type: CardType = model?.cloze ? "cloze" : model?.templates === 2 && fields.length >= 2 ? "reversed" : "basic";
			notes.push({
				guid: String(guid),
				type,
				deck: decks.get(own[0].deck) ?? "Imported",
				tags: String(tags).split(" ").filter(Boolean).map(t => t.split("::").join("/")),
				fields,
				cards: own.map(o => o.card),
			});
		}
		return { notes, media };
	} finally {
		db.close();
	}
}

const MODELS: Record<CardType, number> = { basic: 1765000000001, reversed: 1765000000002, cloze: 1765000000003 };

function model(type: CardType, now: number) {
	const cloze = type === "cloze";
	const names = cloze ? ["Text", "Back Extra"] : ["Front", "Back"];
	const template = (name: string, ord: number, qfmt: string, afmt: string) => ({ name, ord, qfmt, afmt, did: null, bqfmt: "", bafmt: "" });
	const card = (n: string, ord: number, q: string, a: string) => template(n, ord, `{{${q}}}`, `{{FrontSide}}\n<hr id=answer>\n{{${a}}}`);
	return {
		id: MODELS[type],
		name: cloze ? "Cardleaf Cloze" : type === "reversed" ? "Cardleaf Basic (and reversed)" : "Cardleaf Basic",
		type: cloze ? 1 : 0,
		mod: now,
		usn: -1,
		sortf: 0,
		did: 1,
		tmpls: cloze
			? [template("Cloze", 0, "{{cloze:Text}}", "{{cloze:Text}}<br>\n{{Back Extra}}")]
			: [card("Card 1", 0, "Front", "Back"), ...(type === "reversed" ? [card("Card 2", 1, "Back", "Front")] : [])],
		flds: names.map((name, ord) => ({ name, ord, sticky: false, rtl: false, font: "Arial", size: 20, media: [] })),
		css: ".card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white; }\n.cloze { font-weight: bold; color: blue; }",
		latexPre: "\\documentclass[12pt]{article}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\begin{document}\n",
		latexPost: "\\end{document}",
		latexsvg: false,
		req: cloze ? [] : type === "reversed" ? [[0, "any", [0]], [1, "any", [1]]] : [[0, "any", [0]]],
		tags: [],
		vers: [],
	};
}

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`;

async function checksum(text: string): Promise<number> {
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", strToU8(text) as Uint8Array<ArrayBuffer>));
	return ((hash[0] << 24) | (hash[1] << 16) | (hash[2] << 8) | hash[3]) >>> 0;
}

/** Writes a package in the legacy format, which every Anki version reads. */
export async function writeApkg(SQL: SqlJsStatic, pkg: AnkiPackage, date = new Date()): Promise<Uint8Array> {
	const ms = date.getTime();
	const now = Math.floor(ms / 1000);
	// Collection creation day, far enough back that overdue cards keep a positive day number.
	const crt = now - 3650 * DAY;
	const deckIds = new Map<string, number>();
	const deckJson: Record<string, unknown> = {};
	const addDeck = (id: number, name: string) => {
		deckJson[id] = {
			id, name, mod: now, usn: -1, desc: "", dyn: 0, conf: 1, collapsed: false, browserCollapsed: false,
			extendNew: 0, extendRev: 0, newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], timeToday: [0, 0],
		};
	};
	addDeck(1, "Default");
	const deckId = (path: string) => {
		const name = path.split("/").join("::");
		let id = deckIds.get(name);
		if (!id) {
			id = ms + deckIds.size + 1;
			deckIds.set(name, id);
			addDeck(id, name);
		}
		return id;
	};

	const db = new SQL.Database();
	try {
		db.run(SCHEMA);
		let noteId = ms;
		let cardId = ms;
		let position = 0;
		for (const note of pkg.notes) {
			const parts = note.deck.split("/");
			for (let i = 1; i < parts.length; i++) deckId(parts.slice(0, i).join("/"));
			const did = deckId(note.deck);
			const plain = note.fields[0].replace(/<img[^>]*src="([^"]*)"[^>]*>/g, " $1 ").replace(/<[^>]*>/g, "");
			const id = noteId++;
			db.run("INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?)", [
				id, note.guid, MODELS[note.type], now, -1,
				note.tags.length ? ` ${note.tags.map(t => t.split("/").join("::")).join(" ")} ` : "",
				note.fields.join(SEP), plain, await checksum(plain), 0, "",
			]);
			position++;
			for (const card of note.cards) {
				const r = card.review;
				const kind = r ? 2 : 0;
				db.run("INSERT INTO cards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
					cardId++, id, did, card.ord, now, -1, kind, card.suspended ? -1 : kind,
					r ? Math.floor((r.due.getTime() / 1000 - crt) / DAY) : position,
					r?.interval ?? 0, r ? Math.round(r.ease * 1000) : 0, r?.reps ?? 0, r?.lapses ?? 0, 0, 0, 0, 0, "",
				]);
			}
		}
		const conf = { activeDecks: [1], curDeck: 1, newSpread: 0, collapseTime: 1200, timeLim: 0, estTimes: true, dueCounts: true, curModel: null, nextPos: position + 1, sortType: "noteFld", sortBackwards: false, addToCur: true };
		const dconf = {
			"1": {
				id: 1, name: "Default", mod: 0, usn: 0, maxTaken: 60, autoplay: true, timer: 0, replayq: true, dyn: false,
				new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
				rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
				lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
			},
		};
		const types = [...new Set(pkg.notes.map(n => n.type))];
		const models = Object.fromEntries(types.map(t => [MODELS[t], model(t, now)]));
		db.run("INSERT INTO col VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", [
			1, crt, ms, ms, 11, 0, 0, 0,
			JSON.stringify(conf), JSON.stringify(models), JSON.stringify(deckJson), JSON.stringify(dconf), "{}",
		]);

		const files: Record<string, Uint8Array> = { "collection.anki2": db.export() };
		const names: Record<string, string> = {};
		let index = 0;
		for (const [name, data] of pkg.media) {
			names[index] = name;
			files[index++] = data;
		}
		files.media = strToU8(JSON.stringify(names));
		return zipSync(files);
	} finally {
		db.close();
	}
}
