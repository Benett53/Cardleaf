import { clozeNumbers, renderCloze } from "./cloze";
import type { Entry } from "./model";

/** Review units of an entry: the direction for basic cards, the cloze number for cloze entries. */
export function unitOrds(entry: Entry): number[] {
	if (entry.type === "cloze") return clozeNumbers(entry.front);
	return entry.type === "reversed" ? [0, 1] : [0];
}

export const unitKey = (id: string, ord: number) => `${id}:${ord}`;

export function faces(entry: Entry, ord: number): { question: string; answer: string } {
	if (entry.type === "cloze") {
		const extra = entry.back ? `\n\n${entry.back}` : "";
		return { question: renderCloze(entry.front, ord, false), answer: renderCloze(entry.front, ord, true) + extra };
	}
	return ord === 1 ? { question: entry.back, answer: entry.front } : { question: entry.front, answer: entry.back };
}
