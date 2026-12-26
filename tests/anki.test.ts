import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import { readApkg, writeApkg, type AnkiPackage } from "../src/anki/apkg";
import { htmlToMarkdown, markdownToHtml } from "../src/anki/html";

describe("HTML conversion", () => {
	it("reads Anki fields", () => {
		expect(htmlToMarkdown('<div><b>Bold</b>&nbsp;x &lt; y</div><img src="a%20b.png">[sound:s.mp3]')).toBe(
			"**Bold** x < y\n![[a b.png]]![[s.mp3]]",
		);
		expect(htmlToMarkdown("cost $5, \\(a_1 * a_2\\)<br>\\[x &gt; 0\\]")).toBe("cost \\$5, $a_1 * a_2$\n$$x > 0$$");
		expect(htmlToMarkdown("<ul><li>one</li><li>two</li></ul>")).toBe("- one\n\n- two");
	});
	it("does not let imported text become runnable code", () => {
		expect(htmlToMarkdown("```dataviewjs<br>x<br>```")).toBe("\\`\\`\\`dataviewjs\nx\n\\`\\`\\`");
		expect(htmlToMarkdown("<code>$= 1</code> <code>a</code>")).toBe("\\$= 1 `a`");
		expect(htmlToMarkdown("<pre>```js</pre>")).toBe("````\n```js\n````");
	});
	it("writes Anki fields", () => {
		expect(markdownToHtml("**b** *i* \\$5 $a<b$\n![[dir/p.png|200]]", l => l.split("/").pop()!)).toBe(
			'<b>b</b> <i>i</i> $5 \\(a&lt;b\\)<br><img src="p.png">',
		);
		expect(markdownToHtml("$$\n{{c1::\\frac{1}{e^{x}}}}\n$$")).toBe("\\[{{c1::\\frac{1}{e^{x} } }}\\]");
	});
});

describe("packages", () => {
	it("round-trips notes, scheduling and media", async () => {
		const SQL = await initSqlJs();
		const date = new Date("2026-03-01T12:00:00Z");
		const due = new Date("2026-03-05T12:00:00Z");
		const pkg: AnkiPackage = {
			notes: [
				{ guid: "cl-1", type: "reversed", deck: "Uni/Math", tags: ["a/b"], fields: ["q", "a"], cards: [
					{ ord: 0, suspended: false, review: { due, interval: 7, ease: 2.5, reps: 3, lapses: 1 } },
					{ ord: 1, suspended: true },
				] },
				{ guid: "cl-2", type: "cloze", deck: "Uni", tags: [], fields: ["{{c1::x}}", ""], cards: [{ ord: 0, suspended: false }] },
			],
			media: new Map([["p.png", new Uint8Array([1, 2, 3])]]),
		};
		const back = readApkg(SQL, await writeApkg(SQL, pkg, date));
		expect(back.media.get("p.png")).toEqual(new Uint8Array([1, 2, 3]));
		expect(back.notes.map(n => [n.guid, n.type, n.deck, n.tags, n.fields])).toEqual(
			pkg.notes.map(n => [n.guid, n.type, n.deck, n.tags, n.fields]),
		);
		const [first, second] = back.notes[0].cards;
		expect(first.review).toMatchObject({ interval: 7, ease: 2.5, reps: 3, lapses: 1 });
		expect(Math.abs(+first.review!.due - +due)).toBeLessThanOrEqual(86_400_000);
		expect(second.suspended).toBe(true);
	});
});
