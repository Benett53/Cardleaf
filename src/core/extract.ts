import { findClozes, wrapCloze } from "./cloze";
import type { CardType } from "./model";

export interface Candidate {
	type: CardType;
	front: string;
	back: string;
	tags: string[];
	/** 1-based line in the note. */
	line: number;
}

const INLINE = /^(.*?\S)\s+(:::?)\s+(\S.*)$/;
const SEPARATOR = /^\s*(\?\??)\s*$/;

/** Removes list, quote, task and heading markers. */
const strip = (line: string) =>
	line.replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?|#{1,6}\s+)?/, "").replace(/\s\^[\w-]+$/, "").trim();

function takeTags(text: string): { text: string; tags: string[] } {
	const tags: string[] = [];
	const rest = text.replace(/(?:\s+#[\p{L}\p{N}_/-]+)+\s*$/u, run => {
		tags.push(...run.trim().split(/\s+/).map(t => t.slice(1)));
		return "";
	});
	return { text: rest.trim(), tags };
}

function highlightsToClozes(text: string): string {
	let out = text;
	let match: RegExpMatchArray | null;
	while ((match = out.match(/==(?!\s)([^=\n]+?)(?<!\s)==/))) {
		const from = match.index!;
		const plain = out.slice(0, from) + match[1] + out.slice(from + match[0].length);
		out = wrapCloze(plain, from, from + match[1].length).text;
	}
	return out;
}

/**
 * Finds cards written in a note:
 *   front :: back            basic
 *   front ::: back           reversed
 *   question lines / ? / answer lines     basic (`??` reversed)
 *   lines with {{c1::…}} or ==highlight==  cloze
 */
export function extractCards(note: string, highlights = true): Candidate[] {
	const lines = note.split(/\r?\n/);
	const found: Candidate[] = [];
	let start = 0;
	if (lines[0] === "---") {
		const close = lines.indexOf("---", 1);
		if (close > 0) start = close + 1;
	}

	let paragraph: { text: string; line: number }[] = [];
	let fence = "";
	let math = false;
	const flush = () => {
		const sep = paragraph.findIndex(p => SEPARATOR.test(p.text));
		if (sep > 0 && sep < paragraph.length - 1) {
			const front = takeTags(paragraph.slice(0, sep).map(p => strip(p.text)).join("\n"));
			const back = takeTags(paragraph.slice(sep + 1).map(p => p.text).join("\n"));
			found.push({
				type: paragraph[sep].text.trim() === "??" ? "reversed" : "basic",
				front: front.text,
				back: back.text,
				tags: [...front.tags, ...back.tags],
				line: paragraph[0].line,
			});
		} else {
			for (const p of paragraph) single(p.text, p.line);
		}
		paragraph = [];
	};
	const single = (raw: string, line: number) => {
		const { text, tags } = takeTags(strip(raw));
		const masked = text.replace(/`[^`]*`|\$[^$]*\$/g, m => "x".repeat(m.length));
		const inline = masked.match(INLINE);
		if (inline && !findClozes(text).length) {
			const at = masked.indexOf(inline[2], inline[1].length);
			found.push({
				type: inline[2] === ":::" ? "reversed" : "basic",
				front: text.slice(0, at).trim(),
				back: text.slice(at + inline[2].length).trim(),
				tags,
				line,
			});
			return;
		}
		if (/^\|/.test(text)) return;
		const cloze = highlights ? highlightsToClozes(text) : text;
		if (findClozes(cloze).length) found.push({ type: "cloze", front: cloze, back: "", tags, line });
	};

	for (let i = start; i < lines.length; i++) {
		const text = lines[i];
		const marker = text.match(/^\s*(```+|~~~+)/)?.[1];
		if (fence) {
			if (marker && marker.startsWith(fence)) fence = "";
			continue;
		}
		if (marker) {
			flush();
			fence = marker;
			continue;
		}
		if (!math && (!text.trim() || /^#{1,6}\s/.test(text))) {
			flush();
			if (text.trim()) single(text, i + 1);
			continue;
		}
		// Keep a $$ block together as one line.
		const toggles = (text.match(/\$\$/g)?.length ?? 0) % 2 === 1;
		if (math) paragraph[paragraph.length - 1].text += "\n" + text;
		else paragraph.push({ text, line: i + 1 });
		if (toggles) math = !math;
	}
	flush();
	return found;
}

/** Splits an editor selection into front and back. */
export function splitSelection(selection: string): { type: CardType; front: string; back: string; tags: string[] } {
	const text = selection.trim();
	const cards = extractCards(text, false);
	if (cards.length === 1 && cards[0].line === 1) return cards[0];
	const [first, ...rest] = text.split("\n");
	const { text: front, tags } = takeTags(strip(first));
	return { type: "basic", front, back: rest.join("\n").trim(), tags };
}

const plain = (e: { type: CardType; front: string }) =>
	e.type === "cloze" ? e.front.replace(/\{\{c\d+::|\}\}/g, "") : e.front;

/**
 * Compares a card found in a note with the entries already collected from that note, without
 * writing ids into the note: same question and answer is known, same question or answer is changed.
 */
export function classify<T extends { type: CardType; front: string; back: string }>(
	c: Candidate,
	existing: T[],
): { status: "new" | "changed" | "same"; match?: T } {
	const same = existing.find(e => e.type === c.type && e.front === c.front && (c.type === "cloze" || e.back === c.back));
	if (same) return { status: "same", match: same };
	const match =
		existing.find(e => (e.type === "cloze") === (c.type === "cloze") && plain(e) === plain(c)) ??
		(c.type === "cloze" || !c.back ? undefined : existing.find(e => e.type !== "cloze" && e.back === c.back));
	return match ? { status: "changed", match } : { status: "new" };
}
