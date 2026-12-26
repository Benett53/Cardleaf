export interface Cloze {
	start: number;
	end: number;
	num: number;
	answer: string;
	hint?: string;
	/** Whether the cloze sits inside `$…$` or `$$…$$`. */
	math: boolean;
}

/** Finds `{{c1::answer::hint}}`. Braces inside the answer (LaTeX) are counted. */
export function findClozes(text: string): Cloze[] {
	const found: Cloze[] = [];
	const open = /\{\{c(\d+)::/g;
	let match: RegExpExecArray | null;
	while ((match = open.exec(text))) {
		const from = match.index + match[0].length;
		let depth = 0;
		let split = -1;
		for (let i = from; i < text.length; i++) {
			const c = text[i];
			if (c === "\\") i++;
			else if (c === "{") depth++;
			else if (c === "}") {
				if (depth > 0) depth--;
				else if (text[i + 1] === "}") {
					const answer = text.slice(from, split < 0 ? i : split);
					found.push({
						start: match.index,
						end: i + 2,
						num: Number(match[1]),
						answer,
						...(split < 0 ? {} : { hint: text.slice(split + 2, i) }),
						math: inMath(text, match.index),
					});
					open.lastIndex = i + 2;
					break;
				}
			} else if (c === ":" && text[i + 1] === ":" && depth === 0 && split < 0) {
				split = i;
				i++;
			}
		}
	}
	return found.filter(c => c.num > 0);
}

export function inMath(text: string, pos: number): boolean {
	let mode: "" | "$" | "$$" = "";
	let code = false;
	for (let i = 0; i < pos; i++) {
		const c = text[i];
		if (c === "\\") i++;
		else if (c === "`" && !mode) code = !code;
		else if (c === "$" && !code) {
			const double: boolean = text[i + 1] === "$" && mode !== "$";
			if (mode) mode = "";
			else mode = double ? "$$" : "$";
			if (double) i++;
		}
	}
	return mode !== "";
}

export const clozeNumbers = (text: string): number[] =>
	[...new Set(findClozes(text).map(c => c.num))].sort((a, b) => a - b);

/** Markdown for one cloze card: cloze `num` hidden or highlighted, all others shown. */
export function renderCloze(text: string, num: number, reveal: boolean): string {
	let out = "";
	let last = 0;
	for (const c of findClozes(text)) {
		let part = c.answer;
		if (c.num === num) {
			if (c.math) part = reveal ? `\\boxed{${c.answer}}` : `\\boxed{\\text{${c.hint ?? "…"}}}`;
			else part = reveal ? `<mark>${c.answer}</mark>` : `**[${c.hint ?? "…"}]**`;
		}
		out += text.slice(last, c.start) + part;
		last = c.end;
	}
	return out + text.slice(last);
}

/** Wraps a range in a cloze, numbered after the highest one already in the text. */
export function wrapCloze(text: string, from: number, to: number, reuse = false): { text: string; end: number } {
	const nums = clozeNumbers(text);
	const max = nums.length ? nums[nums.length - 1] : 0;
	const num = reuse && max ? max : max + 1;
	const answer = text.slice(from, to);
	const wrapped = `{{c${num}::${answer}${answer.endsWith("}") ? " " : ""}}}`;
	return { text: text.slice(0, from) + wrapped + text.slice(to), end: from + wrapped.length };
}
