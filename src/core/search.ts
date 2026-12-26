import type { Entry } from "./model";
import type { SchedState } from "./schedule";

export interface Row {
	entry: Entry;
	deck: string;
	states: (SchedState | undefined)[];
}

/** Space separated terms, all must match. `deck:`, `tag:` and `is:new|due|learning|review|suspended` filter by field. */
export function matches(row: Row, query: string, now: Date): boolean {
	const e = row.entry;
	const text = `${e.front}\n${e.back}\n${e.source ?? ""}\n${row.deck}\n${e.tags.join(" ")}`.toLowerCase();
	return (query.toLowerCase().match(/(?:\w+:)?"[^"]*"|\S+/g) ?? []).every(term => {
		const negated = term.startsWith("-") && term.length > 1;
		const [, field, raw] = (negated ? term.slice(1) : term).match(/^(?:(deck|tag|is):)?(.*)$/s)!;
		const value = raw.replace(/^"|"$/g, "");
		let hit: boolean;
		if (field === "deck") hit = row.deck.toLowerCase() === value || row.deck.toLowerCase().startsWith(value + "/");
		else if (field === "tag") hit = e.tags.some(t => t.toLowerCase() === value || t.toLowerCase().startsWith(value + "/"));
		else if (field === "is") {
			if (value === "suspended") hit = !!e.suspended;
			else if (value === "new") hit = row.states.some(s => !s?.state);
			else if (value === "due") hit = !e.suspended && row.states.some(s => s?.state && +new Date(s.due) <= +now);
			else if (value === "learning") hit = row.states.some(s => s?.state === 1 || s?.state === 3);
			else hit = value === "review" && row.states.some(s => s?.state === 2);
		} else hit = text.includes(value);
		return hit !== negated;
	});
}
