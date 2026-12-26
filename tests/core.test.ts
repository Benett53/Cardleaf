import { describe, expect, it } from "vitest";
import { parseDeck, removeEntries, serializeEntry, upsertEntries } from "../src/core/cardfile";
import { findClozes, renderCloze, wrapCloze } from "../src/core/cloze";
import { classify, extractCards, splitSelection } from "../src/core/extract";
import { cleanDeckName, parseTags, type Entry } from "../src/core/model";
import { buildQueue, dayStart, intervalLabel, nextUnit, rate, type LogEntry, type SchedState } from "../src/core/schedule";
import { matches } from "../src/core/search";
import { computeStats } from "../src/core/stats";
import { faces, unitOrds } from "../src/core/units";

const entry = (over: Partial<Entry> = {}): Entry => ({ id: "a1", type: "basic", tags: [], front: "Q", back: "A", ...over });

describe("deck files", () => {
	it("round-trips an entry", () => {
		const e = entry({ tags: ["x/y"], source: "My notes/A %% B.md", suspended: true, front: "line 1\n\nline 2" });
		expect(parseDeck(serializeEntry(e)).blocks[0].entry).toEqual(e);
	});
	it("escapes marker lines in content", () => {
		const e = entry({ front: "%%back%%\n\\%%/cardleaf%%", back: "%%cardleaf {}%%" });
		expect(parseDeck(serializeEntry(e)).blocks[0].entry).toEqual(e);
	});
	it("keeps surrounding text when updating and removing", () => {
		let text = "# Title\n";
		text = upsertEntries(text, [entry()]);
		text = upsertEntries(text, [entry({ id: "b2", front: "Q2" })]);
		text = upsertEntries(text + "\nfooter\n", [entry({ back: "new" })]);
		expect(parseDeck(text).blocks.map(b => b.entry.back)).toEqual(["new", "A"]);
		text = removeEntries(text, ["a1"]);
		expect(text.startsWith("# Title\n\n%%cardleaf")).toBe(true);
		expect(text).toContain("footer");
		expect(parseDeck(text).blocks.map(b => b.entry.id)).toEqual(["b2"]);
	});
	it("reports broken blocks and keeps the following ones", () => {
		const text = "%%cardleaf {broken%%\nQ\n%%cardleaf {\"id\":\"c\",\"type\":\"basic\"}%%\nQ\n%%/cardleaf%%";
		const parsed = parseDeck(text);
		expect(parsed.errors).toEqual([1]);
		expect(parsed.blocks[0].entry.id).toBe("c");
	});
});

describe("cloze", () => {
	it("handles LaTeX braces and hints", () => {
		const [c] = findClozes("$x = {{c1::\\frac{a}{b}}}$");
		expect(c.answer).toBe("\\frac{a}{b}");
		expect(c.math).toBe(true);
		expect(findClozes("{{c2::Paris::city}}")[0]).toMatchObject({ num: 2, answer: "Paris", hint: "city", math: false });
	});
	it("renders one card per number", () => {
		const text = "{{c1::A}} and {{c2::B}}";
		expect(renderCloze(text, 1, false)).toBe("**[…]** and B");
		expect(renderCloze(text, 2, true)).toBe("A and <mark>B</mark>");
		expect(renderCloze("$e^{ {{c1::x}} }$", 1, false)).toBe("$e^{ \\boxed{\\text{…}} }$");
		expect(unitOrds(entry({ type: "cloze", front: text }))).toEqual([1, 2]);
	});
	it("wraps a selection", () => {
		expect(wrapCloze("{{c1::a}} b", 10, 11).text).toBe("{{c1::a}} {{c2::b}}");
		expect(wrapCloze("x^{2}", 0, 5).text).toBe("{{c1::x^{2} }}");
	});
	it("swaps faces for the reverse direction", () => {
		expect(faces(entry({ type: "reversed" }), 1)).toEqual({ question: "A", answer: "Q" });
	});
});

describe("collecting from notes", () => {
	const note = [
		"---", "key: a :: b", "---",
		"# Topic",
		"- Capital of France :: Paris #geo",
		"- Hund ::: dog",
		"",
		"What is a limit?",
		"?",
		"A value that",
		"is approached.",
		"",
		"The ==mitochondria== makes ATP.",
		"status:: done and `a :: b`",
		"```", "code :: not a card", "```",
		"Area? :: $$\\pi r^2$$",
	].join("\n");
	it("finds all four forms", () => {
		expect(extractCards(note).map(c => [c.type, c.front, c.back, c.line])).toEqual([
			["basic", "Capital of France", "Paris", 5],
			["reversed", "Hund", "dog", 6],
			["basic", "What is a limit?", "A value that\nis approached.", 8],
			["cloze", "The {{c1::mitochondria}} makes ATP.", "", 13],
			["basic", "Area?", "$$\\pi r^2$$", 18],
		]);
		expect(extractCards(note)[0].tags).toEqual(["geo"]);
		expect(extractCards(note, false)).toHaveLength(4);
	});
	it("keeps a display math block inside a multiline answer", () => {
		const [c] = extractCards("Gauss?\n?\n$$\n\n\\sum k\n$$");
		expect(c.back).toBe("$$\n\n\\sum k\n$$");
	});
	it("recognises already collected cards", () => {
		const known = [{ type: "basic" as const, front: "Q", back: "A" }];
		const c = (front: string, back: string) => ({ type: "basic" as const, front, back, tags: [], line: 1 });
		expect(classify(c("Q", "A"), known).status).toBe("same");
		expect(classify(c("Q", "B"), known).status).toBe("changed");
		expect(classify(c("R", "A"), known).status).toBe("changed");
		expect(classify(c("R", "B"), known).status).toBe("new");
	});
	it("splits a selection", () => {
		expect(splitSelection("a :: b")).toMatchObject({ front: "a", back: "b" });
		expect(splitSelection("## Heading\nbody\nmore")).toMatchObject({ front: "Heading", back: "body\nmore" });
		expect(splitSelection("just this")).toMatchObject({ front: "just this", back: "" });
	});
});

describe("scheduling", () => {
	const now = new Date(2026, 0, 10, 12);
	const limits = { newPerDay: 2, reviewsPerDay: 10, rolloverHour: 4, burySiblings: true };
	const unit = (id: string, ord = 0) => ({ id, key: `${id}:${ord}` });
	const review = (due: Date): SchedState => ({ due: due.toISOString(), stability: 10, difficulty: 5, scheduled_days: 10, learning_steps: 0, reps: 3, lapses: 0, state: 2, last_review: new Date(+due - 10 * 86_400_000).toISOString() });

	it("orders intervals by grade", () => {
		const due = [1, 2, 3, 4].map(g => +new Date(rate(undefined, g, now, 0.9, false).due));
		expect([...due].sort((a, b) => a - b)).toEqual(due);
		expect(rate(review(now), 3, now, 0.9, false).scheduled_days).toBeGreaterThan(10);
		expect(rate(review(now), 1, now, 0.9, false)).toMatchObject({ state: 3, lapses: 1 });
	});
	it("starts the day at the rollover hour", () => {
		expect(dayStart(new Date(2026, 0, 10, 3), 4)).toEqual(new Date(2026, 0, 9, 4));
		expect(intervalLabel(600_000)).toBe("10 min");
		expect(intervalLabel(45 * 86_400_000)).toBe("1.5 mo");
	});
	it("applies limits, burying and suspension", () => {
		const units = [unit("a"), unit("a", 1), unit("b"), unit("c"), unit("d"), { ...unit("e"), suspended: true }];
		const states = { "d:0": review(new Date(2026, 0, 10, 23)) };
		const q = buildQueue(units, states, [], now, limits);
		expect(q.review.map(u => u.key)).toEqual(["d:0"]);
		expect(q.fresh.map(u => u.key)).toEqual(["a:0", "b:0"]);
		expect(nextUnit(q, states, now)?.key).toBe("d:0");
		const log: LogEntry[] = [{ t: now.toISOString(), key: "a:0", g: 3, s: 0 }];
		expect(buildQueue(units, states, log, now, limits).fresh.map(u => u.key)).toEqual(["a:0"]);
	});
	it("shows learning cards early when nothing else is left", () => {
		const s = rate(undefined, 1, now);
		const q = buildQueue([unit("a")], { "a:0": s }, [], now, limits);
		expect(q.learning).toHaveLength(0);
		expect(nextUnit(q, { "a:0": s }, now)?.key).toBe("a:0");
	});
	it("computes statistics", () => {
		const day = (d: number) => new Date(2026, 0, d, 12).toISOString();
		const log = [{ t: day(8), key: "a:0", g: 1, s: 2 }, { t: day(9), key: "a:0", g: 3, s: 2 }];
		const stats = computeStats([unit("a"), unit("b")], { "a:0": review(new Date(2026, 0, 12)) }, log, now, 4);
		expect(stats).toMatchObject({ retention: 0.5, streak: 2, counts: { new: 1, review: 1 } });
		expect(stats.forecast[1]).toBe(1);
		expect(stats.history.slice(-3)).toEqual([1, 1, 0]);
	});
});

describe("search and input", () => {
	const row = { entry: entry({ tags: ["math/analysis"], front: "Limit of sin x" }), deck: "Uni/Math", states: [undefined] };
	it("filters by field, phrase and negation", () => {
		for (const q of ["limit", "deck:uni tag:math", '"of sin"', "is:new -is:suspended"]) expect(matches(row, q, new Date()), q).toBe(true);
		for (const q of ["deck:math", "tag:ma", "is:due", "-limit"]) expect(matches(row, q, new Date()), q).toBe(false);
	});
	it("cleans deck names and tags", () => {
		expect(cleanDeckName(" Uni::Math/../ a?b ")).toBe("Uni/Math/ab");
		expect(parseTags("#a, b a")).toEqual(["a", "b"]);
	});
});
