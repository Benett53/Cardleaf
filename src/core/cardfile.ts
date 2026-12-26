import type { CardType, Entry } from "./model";

/*
 * Deck files are plain Markdown. Each entry is a block of comment markers:
 *
 *   %%cardleaf {"id":"x","type":"basic"}%%
 *   front
 *   %%back%%
 *   back
 *   %%/cardleaf%%
 *
 * Text outside the blocks belongs to the user and is kept as it is.
 */

const OPEN = "%%cardleaf ";
const BACK = "%%back%%";
const CLOSE = "%%/cardleaf%%";
const TYPES: CardType[] = ["basic", "reversed", "cloze"];
const MARKER = /^\\*%%(cardleaf |back%%$|\/cardleaf%%$)/;

export interface Block {
	entry: Entry;
	/** First and last line of the block, inclusive. */
	start: number;
	end: number;
}

export interface ParsedDeck {
	blocks: Block[];
	/** Line numbers (1-based) of blocks that could not be read. */
	errors: number[];
}

const escapeLines = (text: string) => text.split("\n").map(l => (MARKER.test(l) ? "\\" + l : l));
const unescapeLines = (lines: string[]) =>
	lines.map(l => (l.startsWith("\\") && MARKER.test(l) ? l.slice(1) : l)).join("\n").trim();

export function parseDeck(text: string): ParsedDeck {
	const lines = text.split(/\r?\n/);
	const blocks: Block[] = [];
	const errors: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trimEnd();
		if (!line.startsWith(OPEN)) continue;
		let end = i + 1;
		let back = -1;
		for (; end < lines.length; end++) {
			const l = lines[end].trimEnd();
			if (l === CLOSE || l.startsWith(OPEN)) break;
			if (l === BACK && back < 0) back = end;
		}
		const meta = readMeta(line);
		if (!meta || lines[end]?.trimEnd() !== CLOSE) {
			errors.push(i + 1);
			i = end - 1;
			continue;
		}
		blocks.push({
			start: i,
			end,
			entry: {
				...meta,
				front: unescapeLines(lines.slice(i + 1, back < 0 ? end : back)),
				back: back < 0 ? "" : unescapeLines(lines.slice(back + 1, end)),
			},
		});
		i = end;
	}
	return { blocks, errors };
}

function readMeta(line: string): Omit<Entry, "front" | "back"> | null {
	if (!line.endsWith("%%")) return null;
	try {
		const m = JSON.parse(line.slice(OPEN.length, -2));
		if (typeof m.id !== "string" || !m.id || !TYPES.includes(m.type)) return null;
		return {
			id: m.id,
			type: m.type,
			tags: Array.isArray(m.tags) ? m.tags.filter((t: unknown) => typeof t === "string") : [],
			...(typeof m.source === "string" ? { source: m.source } : {}),
			...(m.suspended ? { suspended: true } : {}),
		};
	} catch {
		return null;
	}
}

export function serializeEntry(e: Entry): string {
	const meta = {
		id: e.id,
		type: e.type,
		...(e.tags.length ? { tags: e.tags } : {}),
		...(e.source ? { source: e.source } : {}),
		...(e.suspended ? { suspended: true } : {}),
	};
	const back = e.back.trim();
	return [
		OPEN + JSON.stringify(meta) + "%%",
		...escapeLines(e.front.trim()),
		...(back ? [BACK, ...escapeLines(back)] : []),
		CLOSE,
	].join("\n");
}

/** Replaces the blocks with the same ids and appends the others. */
export function upsertEntries(text: string, entries: Entry[]): string {
	const lines = text.split(/\r?\n/);
	const pending = new Map(entries.map(e => [e.id, e]));
	const replace: { block: Block; entry: Entry }[] = [];
	for (const block of parseDeck(text).blocks) {
		const entry = pending.get(block.entry.id);
		if (!entry) continue;
		pending.delete(entry.id);
		replace.push({ block, entry });
	}
	// From the end, so that earlier line numbers stay valid.
	for (const { block, entry } of replace.reverse()) lines.splice(block.start, block.end - block.start + 1, serializeEntry(entry));
	const body = lines.join("\n");
	if (!pending.size) return body;
	const head = body.trimEnd();
	return (head ? head + "\n\n" : "") + [...pending.values()].map(serializeEntry).join("\n\n") + "\n";
}

export function removeEntries(text: string, ids: string[]): string {
	const lines = text.split(/\r?\n/);
	const drop = new Set(ids);
	for (const block of parseDeck(text).blocks.reverse()) {
		if (!drop.has(block.entry.id)) continue;
		const blank = lines[block.end + 1] === "" ? 1 : 0;
		lines.splice(block.start, block.end - block.start + 1 + blank);
	}
	return lines.join("\n");
}
