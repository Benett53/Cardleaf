import type { App } from "obsidian";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import wasm from "sql.js/dist/sql-wasm-browser.wasm";
import { cleanDeckName, type Entry } from "../core/model";
import type { SchedState } from "../core/schedule";
import { unitKey, unitOrds } from "../core/units";
import type { Item, Store } from "../store";
import { readApkg, writeApkg, type AnkiCard, type AnkiNote } from "./apkg";
import { htmlToMarkdown, markdownToHtml } from "./html";

let sql: Promise<SqlJsStatic> | undefined;
const loadSql = () => (sql ??= initSqlJs({ wasmBinary: wasm.slice().buffer }));

const DAY = 86_400_000;
const GUID_PREFIX = "cl-";

const entryId = (guid: string) =>
	guid.startsWith(GUID_PREFIX)
		? guid.slice(GUID_PREFIX.length)
		: "anki-" + [...guid].map(c => c.charCodeAt(0).toString(36)).join(".");

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Stores package media under `<card folder>/media` and returns the name each file got. */
async function saveMedia(app: App, store: Store, media: Map<string, Uint8Array>): Promise<Map<string, string>> {
	const names = new Map<string, string>();
	if (!media.size) return names;
	const folder = `${store.folder}/media`;
	await store.ensureFolder(folder);
	for (const [original, data] of media) {
		// Only the file name is used, never a path from the package.
		const clean = original.split(/[\\/]/).pop()!.replace(/[[\]|#^:*?"<>]/g, "_").replace(/^\.+/, "") || "file";
		const dot = clean.lastIndexOf(".");
		const [base, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ""];
		for (let n = 0; ; n++) {
			const name = n ? `${base}-${n}${ext}` : clean;
			const path = `${folder}/${name}`;
			if (!(await app.vault.adapter.exists(path))) {
				await app.vault.createBinary(path, data.slice().buffer);
			} else if (!same(new Uint8Array(await app.vault.adapter.readBinary(path)), data)) continue;
			names.set(original, name);
			break;
		}
	}
	return names;
}

const toState = (card: AnkiCard): SchedState | undefined => {
	const r = card.review;
	if (!r) return undefined;
	return {
		due: r.due.toISOString(),
		stability: Math.max(0.1, r.interval),
		difficulty: Math.min(10, Math.max(1, 5 + (2.5 - r.ease) * 4)),
		scheduled_days: r.interval,
		learning_steps: 0,
		reps: r.reps,
		lapses: r.lapses,
		state: 2,
		last_review: new Date(+r.due - r.interval * DAY).toISOString(),
	};
};

/** Adds the notes of a package. Cards imported before are updated and keep their review state. */
export async function importApkg(app: App, store: Store, bytes: Uint8Array): Promise<{ added: number; updated: number }> {
	const { notes, media } = readApkg(await loadSql(), bytes);
	const names = await saveMedia(app, store, media);
	const convert = (html = "") => htmlToMarkdown(html, n => names.get(n) ?? n);
	const known = new Map((await store.load()).items.map(i => [i.entry.id, i]));
	const decks = new Map<string, Entry[]>();
	const states: Record<string, SchedState> = {};
	let added = 0;
	let updated = 0;

	for (const note of notes) {
		const id = entryId(note.guid);
		const existing = known.get(id);
		const [first, ...rest] = note.fields.map(f => convert(f));
		const entry: Entry = {
			id,
			type: note.type,
			front: first ?? "",
			back: rest.filter(Boolean).join("\n\n"),
			tags: note.tags,
			...(existing?.entry.source ? { source: existing.entry.source } : {}),
			...((existing ? existing.entry.suspended : note.cards.every(c => c.suspended)) ? { suspended: true } : {}),
		};
		if (existing) updated++;
		else added++;
		const deck = existing?.deck ?? (cleanDeckName(note.deck) || "Imported");
		const list = decks.get(deck);
		if (list) list.push(entry);
		else decks.set(deck, [entry]);
		for (const card of note.cards) {
			const state = toState(card);
			if (state) states[unitKey(id, note.type === "cloze" ? card.ord + 1 : card.ord)] = state;
		}
	}
	for (const [deck, entries] of decks) await store.save(deck, entries);
	if (Object.keys(states).length) {
		await store.updateStates(cards => {
			for (const [key, state] of Object.entries(states)) cards[key] ??= state;
		});
	}
	return { added, updated };
}

/** Writes the given entries to an .apkg file in the card folder and returns its path. */
export async function exportApkg(app: App, store: Store, items: Item[]): Promise<{ path: string; missing: string[] }> {
	const states = await store.states();
	const media = new Map<string, Uint8Array>();
	const names = new Map<string, string>();
	const missing = new Set<string>();
	const notes: AnkiNote[] = [];

	for (const { entry, deck, file } of items) {
		const found: { link: string; path: string }[] = [];
		const collect = (link: string) => {
			const target = app.metadataCache.getFirstLinkpathDest(link.split("#")[0], file.path);
			if (!target) {
				missing.add(link);
				return null;
			}
			let name = names.get(target.path);
			if (!name) {
				const taken = new Set(names.values());
				name = target.name;
				for (let n = 1; taken.has(name); n++) name = `${target.basename}-${n}.${target.extension}`;
				names.set(target.path, name);
			}
			found.push({ link: name, path: target.path });
			return name;
		};
		const fields = [markdownToHtml(entry.front, collect), markdownToHtml(entry.back, collect)];
		for (const { link, path } of found) {
			if (!media.has(link)) media.set(link, new Uint8Array(await app.vault.adapter.readBinary(path)));
		}
		const cards = unitOrds(entry).map(ord => {
			const s = states[unitKey(entry.id, ord)];
			const card: AnkiCard = { ord: entry.type === "cloze" ? ord - 1 : ord, suspended: !!entry.suspended };
			if (s && (s.state === 2 || s.state === 3)) {
				card.review = { due: new Date(s.due), interval: Math.max(1, s.scheduled_days), ease: 2.5, reps: s.reps, lapses: s.lapses };
			}
			return card;
		});
		if (!cards.length) continue;
		const guid = entry.id.startsWith("anki-")
			? String.fromCharCode(...entry.id.slice(5).split(".").map(c => parseInt(c, 36)))
			: GUID_PREFIX + entry.id;
		notes.push({ guid, type: entry.type, deck, tags: entry.tags, fields, cards });
	}

	const bytes = await writeApkg(await loadSql(), { notes, media });
	await store.ensureFolder(`${store.folder}/export`);
	const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
	const path = `${store.folder}/export/cardleaf-${stamp}.apkg`;
	await app.vault.adapter.writeBinary(path, bytes.slice().buffer);
	return { path, missing: [...missing] };
}
