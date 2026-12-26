export type CardType = "basic" | "reversed" | "cloze";

/** One entry in a deck file. For cloze entries `front` is the cloze text and `back` optional extra text. */
export interface Entry {
	id: string;
	type: CardType;
	tags: string[];
	front: string;
	back: string;
	source?: string;
	suspended?: boolean;
}

export function newId(now = Date.now(), random = Math.random()): string {
	return now.toString(36) + Math.floor(random * 36 ** 4).toString(36).padStart(4, "0");
}

export function parseTags(input: string): string[] {
	return [...new Set(input.split(/[\s,]+/).map(t => t.replace(/^#+/, "")).filter(Boolean))];
}

/** Turns user input into a safe vault path relative to the card folder. */
export function cleanDeckName(name: string): string {
	return name
		.replace(/::/g, "/")
		.split("/")
		.map(part => part.replace(/[\\:*?"<>|#^[\]]/g, "").trim().replace(/^\.+/, ""))
		.filter(Boolean)
		.join("/");
}
