import { Component, ItemView, Notice, Scope, WorkspaceLeaf, debounce } from "obsidian";
import { buildQueue, dayStart, intervalLabel, nextUnit, rate, type LogEntry, type SchedState } from "../core/schedule";
import { matches } from "../core/search";
import { computeStats } from "../core/stats";
import { faces } from "../core/units";
import type CardleafPlugin from "../main";
import { inDeck, unitsOf, type Item, type ItemUnit } from "../store";
import { barChart } from "./chart";
import { ConfirmModal, renderMarkdown, report } from "./common";
import { EditorModal } from "./editor";

export const VIEW_TYPE = "cardleaf";
export type Mode = "decks" | "browse" | "stats" | "study";

const RATINGS = ["Again", "Hard", "Good", "Easy"];
const PAGE = 200;

interface Current {
	unit: ItemUnit;
	prev?: SchedState;
	shownAt: number;
	/** Set once the answer is shown: the resulting state per rating. */
	options?: SchedState[];
}

export class CardleafView extends ItemView {
	private mode: Mode = "decks";
	private deck = "";
	private query = "";
	private current?: Current;
	private history: { key: string; prev?: SchedState; log: LogEntry }[] = [];
	private busy = false;
	private generation = 0;
	/** Owns what MarkdownRenderer creates for the current card. */
	private rendered?: Component;
	readonly refresh = debounce(() => {
		if (this.mode !== "study") void this.render();
	}, 400, true);

	constructor(leaf: WorkspaceLeaf, private plugin: CardleafPlugin) {
		super(leaf);
		this.scope = new Scope(this.app.scope);
		const key = (mods: ("Mod" | "Shift")[], k: string, fn: () => void) =>
			this.scope!.register(mods, k, () => {
				if (this.mode !== "study" || document.activeElement instanceof HTMLInputElement) return true;
				fn();
				return false;
			});
		key([], " ", () => (this.current?.options ? this.answer(3) : this.reveal()));
		key([], "Enter", () => (this.current?.options ? this.answer(3) : this.reveal()));
		for (let g = 1; g <= 4; g++) key([], String(g), () => this.answer(g));
		key([], "e", () => this.edit());
		key([], "s", () => this.suspend());
		key([], "u", () => this.undo());
		key(["Mod"], "z", () => this.undo());
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Cardleaf";
	}

	getIcon(): string {
		return "layers";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("cardleaf");
		await this.render();
	}

	async show(mode: Mode, deck = ""): Promise<void> {
		this.mode = mode;
		this.deck = deck;
		this.current = undefined;
		this.history = [];
		await this.render();
	}

	async render(): Promise<void> {
		// A later call replaces an earlier one that is still loading.
		const generation = ++this.generation;
		const body = createDiv({ cls: "cardleaf-body" });
		try {
			const header = body.createDiv({ cls: "cardleaf-tabs" });
			for (const [mode, name] of [["decks", "Decks"], ["browse", "Browse"], ["stats", "Statistics"]] as const) {
				const button = header.createEl("button", { text: name });
				button.toggleClass("mod-cta", this.mode === mode);
				button.addEventListener("click", () => void this.show(mode));
			}
			if (this.mode === "study") await this.renderStudy(body);
			else if (this.mode === "browse") await this.renderBrowse(body);
			else if (this.mode === "stats") await this.renderStats(body);
			else await this.renderDecks(body);
		} catch (error) {
			report(error);
			body.createDiv({ cls: "cardleaf-warning", text: String(error instanceof Error ? error.message : error) });
		}
		if (generation === this.generation) this.contentEl.replaceChildren(body);
	}

	private async collection() {
		const { store } = this.plugin;
		const [collection, states, log] = await Promise.all([store.load(), store.states(), store.log()]);
		return { ...collection, states, log };
	}

	private queue(units: ItemUnit[], states: Record<string, SchedState>, log: LogEntry[]) {
		return buildQueue(units, states, log, new Date(), this.plugin.settings);
	}

	private async renderDecks(body: HTMLElement): Promise<void> {
		const { items, decks, warnings, states, log } = await this.collection();
		const actions = body.createDiv({ cls: "cardleaf-actions" });
		const action = (text: string, fn: () => void) => actions.createEl("button", { text }).addEventListener("click", fn);
		action("New card", () => void this.plugin.newCard());
		action("Import Anki", () => this.plugin.importAnki());
		action("Export Anki", () => void this.plugin.exportAnki());
		for (const warning of warnings) body.createDiv({ cls: "cardleaf-warning", text: warning });

		if (!items.length) {
			body.createEl("p", {
				text: "No cards yet. Create one here, or select text in a note and run “Create card from selection”.",
			});
			return;
		}

		const names = new Set<string>();
		for (const deck of decks) {
			const parts = deck.split("/");
			parts.forEach((_, i) => names.add(parts.slice(0, i + 1).join("/")));
		}
		const table = body.createEl("table", { cls: "cardleaf-decks" });
		const head = table.createEl("tr");
		for (const title of ["Deck", "New", "Learning", "Due", "Cards"]) head.createEl("th", { text: title });
		const units = unitsOf(items);
		// Only today's answers count against the limits; filter once instead of once per deck.
		const start = dayStart(new Date(), this.plugin.settings.rolloverHour).toISOString();
		const today = log.filter(l => l.t >= start);
		const row = (name: string, label: string, depth: number) => {
			const own = units.filter(u => inDeck(u.item.deck, name));
			const q = this.queue(own, states, today);
			const tr = table.createEl("tr");
			const link = tr.createEl("td").createEl("a", { text: label });
			link.style.paddingLeft = `${depth * 1.2}em`;
			link.addEventListener("click", () => void this.show("study", name));
			for (const n of [q.fresh.length, q.learning.length + q.later.length, q.review.length, own.length]) {
				tr.createEl("td", { text: String(n), cls: n ? "" : "cardleaf-muted" });
			}
		};
		row("", "All decks", 0);
		for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
			const parts = name.split("/");
			row(name, parts[parts.length - 1], parts.length);
		}
	}

	private async renderStudy(body: HTMLElement): Promise<void> {
		const { items, states, log } = await this.collection();
		const units = unitsOf(items.filter(i => inDeck(i.deck, this.deck)));
		const q = this.queue(units, states, log);

		// Keep the card on screen across re-renders; it changes only after an answer.
		const keep = this.current && units.find(u => u.key === this.current!.unit.key && !u.suspended);
		const unit = keep ?? nextUnit(q, states, new Date());
		const bar = body.createDiv({ cls: "cardleaf-studybar cardleaf-muted" });
		bar.createSpan({ text: this.deck || "All decks" });
		bar.createSpan({ text: `${q.fresh.length} new · ${q.learning.length + q.later.length} learning · ${q.review.length} due` });
		const tools = bar.createSpan({ cls: "cardleaf-actions" });
		const tool = (text: string, fn: () => void) => tools.createEl("button", { text }).addEventListener("click", fn);
		if (this.history.length) tool("Undo (U)", () => this.undo());

		if (!unit) {
			this.current = undefined;
			const next = q.later.length ? Math.min(...q.later.map(u => +new Date(states[u.key].due))) : 0;
			body.createEl("p", {
				text: next
					? `Done for now. The next card is due in ${intervalLabel(next - Date.now())}.`
					: "Done for today.",
			});
			return;
		}
		tool("Edit (E)", () => this.edit());
		tool("Suspend (S)", () => this.suspend());

		if (this.current?.unit.key !== unit.key) this.current = { unit, prev: states[unit.key], shownAt: Date.now() };
		else this.current.unit = unit;
		if (this.rendered) this.removeChild(this.rendered);
		const owner = (this.rendered = this.addChild(new Component()));
		const current = this.current;
		const { entry, file } = unit.item;
		const { question, answer } = faces(entry, unit.ord);
		const card = body.createDiv({ cls: "cardleaf-card" });
		const open = !!current.options;
		// A cloze answer is the question with the gap filled, so it replaces the question.
		if (!(open && entry.type === "cloze")) await renderMarkdown(this.app, question, card.createDiv(), file.path, owner);
		if (open) {
			if (entry.type !== "cloze") card.createEl("hr");
			await renderMarkdown(this.app, answer, card.createDiv(), file.path, owner);
		}
		if (entry.source) {
			const link = card.createEl("a", { cls: "cardleaf-source", text: entry.source.replace(/\.md$/, "") });
			link.addEventListener("click", () => void this.app.workspace.openLinkText(entry.source!, "", "tab"));
		}

		const buttons = body.createDiv({ cls: "cardleaf-answers" });
		if (!current.options) {
			const show = buttons.createEl("button", { cls: "mod-cta", text: "Show answer (Space)" });
			show.addEventListener("click", () => this.reveal());
			return;
		}
		current.options.forEach((option, i) => {
			const button = buttons.createEl("button");
			button.createDiv({ text: `${RATINGS[i]} (${i + 1})` });
			button.createDiv({ cls: "cardleaf-muted", text: intervalLabel(+new Date(option.due) - +new Date(option.last_review!)) });
			button.addEventListener("click", () => this.answer(i + 1));
		});
	}

	private reveal(): void {
		const current = this.current;
		if (!current || current.options || this.busy) return;
		const now = new Date();
		current.options = [1, 2, 3, 4].map(g => rate(current.prev, g, now, this.plugin.settings.retention));
		void this.render();
	}

	private run(fn: () => Promise<void>): void {
		if (this.busy) return;
		this.busy = true;
		void fn().catch(report).finally(() => (this.busy = false));
	}

	private answer(grade: number): void {
		const current = this.current;
		const next = current?.options?.[grade - 1];
		if (!current || !next) return;
		this.run(async () => {
			const { key } = current.unit;
			const log: LogEntry = {
				t: next.last_review!,
				key,
				g: grade,
				s: current.prev?.state ?? 0,
				ms: Math.min(60_000, Date.now() - current.shownAt),
			};
			await this.plugin.store.updateStates(cards => (cards[key] = next));
			await this.plugin.store.appendLog(log);
			this.history.push({ key, prev: current.prev, log });
			this.current = undefined;
			await this.render();
		});
	}

	private undo(): void {
		if (!this.history.length) return;
		this.run(async () => {
			const last = this.history.pop()!;
			await this.plugin.store.updateStates(cards => {
				if (last.prev) cards[last.key] = last.prev;
				else delete cards[last.key];
			});
			await this.plugin.store.removeLog(last.log);
			const { items } = await this.plugin.store.load();
			const unit = unitsOf(items).find(u => u.key === last.key);
			this.current = unit && { unit, prev: last.prev, shownAt: Date.now() };
			await this.render();
		});
	}

	private edit(item = this.current?.unit.item): void {
		if (!item) return;
		void this.openEditor(item).catch(report);
	}

	private async openEditor(item: Item): Promise<void> {
		const { decks } = await this.plugin.store.load();
		new EditorModal(this.app, this.plugin, {}, decks, item, () => void this.render()).open();
	}

	private suspend(): void {
		const item = this.current?.unit.item;
		if (!item) return;
		this.run(async () => {
			await this.plugin.store.save(item.deck, [{ ...item.entry, suspended: true }]);
			new Notice("Card suspended. Resume it under Browse.");
			this.current = undefined;
			await this.render();
		});
	}

	private async renderBrowse(body: HTMLElement): Promise<void> {
		const { items, states, warnings } = await this.collection();
		const rows = items.map(item => ({
			...item,
			states: unitsOf([item]).map(u => states[u.key]),
		}));
		const search = body.createEl("input", {
			cls: "cardleaf-search",
			type: "search",
			attr: { placeholder: "Search. Filters: deck: tag: is:due is:new is:suspended" },
		});
		search.value = this.query;
		for (const warning of warnings) body.createDiv({ cls: "cardleaf-warning", text: warning });
		const list = body.createDiv();

		const draw = () => {
			list.empty();
			const now = new Date();
			const found = rows.filter(r => matches(r, this.query, now));
			const bar = list.createDiv({ cls: "cardleaf-actions" });
			bar.createSpan({ cls: "cardleaf-muted", text: `${found.length} of ${rows.length}` });
			const bulk = (text: string, suspended: boolean) => {
				const affected = found.filter(r => !!r.entry.suspended !== suspended);
				if (!affected.length) return;
				bar.createEl("button", { text: `${text} ${affected.length}` }).addEventListener("click", () => {
					new ConfirmModal(this.app, `${text} ${affected.length} cards?`, text, () => this.run(async () => {
						for (const deck of new Set(affected.map(r => r.deck))) {
							const entries = affected.filter(r => r.deck === deck).map(r => ({ ...r.entry, suspended }));
							await this.plugin.store.save(deck, entries);
						}
						await this.render();
					})).open();
				});
			};
			bulk("Suspend", true);
			bulk("Resume", false);

			for (const row of found.slice(0, PAGE)) {
				const { entry, deck } = row;
				const el = list.createDiv({ cls: "cardleaf-row" });
				el.toggleClass("is-suspended", !!entry.suspended);
				const text = el.createDiv({ cls: "cardleaf-row-text" });
				text.createDiv({ cls: "cardleaf-clip", text: entry.front });
				const due = row.states.filter(s => s?.state).map(s => +new Date(s!.due));
				const status = entry.suspended
					? "suspended"
					: !due.length ? "new" : Math.min(...due) <= +now ? "due" : `in ${intervalLabel(Math.min(...due) - +now)}`;
				text.createDiv({
					cls: "cardleaf-muted",
					text: [deck, entry.type, status, ...entry.tags.map(t => "#" + t)].join(" · "),
				});
				const actions = el.createDiv({ cls: "cardleaf-actions" });
				const action = (label: string, fn: () => void) =>
					actions.createEl("button", { text: label }).addEventListener("click", fn);
				action("Edit", () => this.edit(row));
				action(entry.suspended ? "Resume" : "Suspend", () => this.run(async () => {
					await this.plugin.store.save(deck, [{ ...entry, suspended: !entry.suspended }]);
					await this.render();
				}));
				if (entry.source) action("Note", () => void this.app.workspace.openLinkText(entry.source!, "", "tab"));
				action("Delete", () => new ConfirmModal(this.app, "Delete this card and its review state?", "Delete", () => this.run(async () => {
					const keys = unitsOf([row]).map(u => u.key);
					await this.plugin.store.remove(row);
					await this.plugin.store.updateStates(cards => keys.forEach(k => delete cards[k]));
					await this.render();
				})).open());
			}
			if (found.length > PAGE) list.createDiv({ cls: "cardleaf-muted", text: `${found.length - PAGE} more. Narrow the search.` });
		};
		search.addEventListener("input", debounce(() => {
			this.query = search.value;
			draw();
		}, 200, true));
		draw();
	}

	private async renderStats(body: HTMLElement): Promise<void> {
		const { items, states, log } = await this.collection();
		const stats = computeStats(unitsOf(items), states, log, new Date(), this.plugin.settings.rolloverHour);
		const tiles = body.createDiv({ cls: "cardleaf-tiles" });
		const tile = (label: string, value: string | number) => {
			const t = tiles.createDiv({ cls: "cardleaf-tile" });
			t.createDiv({ cls: "cardleaf-muted", text: label });
			t.createDiv({ cls: "cardleaf-value", text: String(value) });
		};
		tile("Cards", stats.total);
		tile("New", stats.counts.new);
		tile("Learning", stats.counts.learning);
		tile("Review", stats.counts.review);
		tile("Suspended", stats.counts.suspended);
		tile("Retention, 30 days", stats.retention === null ? "–" : `${Math.round(stats.retention * 100)} %`);
		tile("Streak", `${stats.streak} d`);
		const days = stats.history.length;
		barChart(body, "Answers per day", stats.history, i => (i === days - 1 ? "today" : `${days - 1 - i} d ago`));
		barChart(body, "Due per day", stats.forecast, i => (i === 0 ? "today" : `in ${i} d`));
	}
}
