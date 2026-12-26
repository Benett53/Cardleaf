import { Editor, MarkdownView, Notice, Plugin, TFile, type MarkdownFileInfo } from "obsidian";
import { exportApkg, importApkg } from "./anki/transfer";
import { findClozes, wrapCloze } from "./core/cloze";
import { extractCards, splitSelection } from "./core/extract";
import { parseTags } from "./core/model";
import { CardleafSettingTab, DEFAULTS, type Settings } from "./settings";
import { Store } from "./store";
import { CollectModal } from "./ui/collect";
import { report } from "./ui/common";
import { EditorModal, type Draft } from "./ui/editor";
import { CardleafView, VIEW_TYPE, type Mode } from "./ui/view";

export default class CardleafPlugin extends Plugin {
	settings: Settings = { ...DEFAULTS };
	store = new Store(this.app, () => this.settings);

	async onload(): Promise<void> {
		this.settings = { ...DEFAULTS, ...((await this.loadData()) as Partial<Settings> | null) };
		this.addSettingTab(new CardleafSettingTab(this.app, this));
		this.registerView(VIEW_TYPE, leaf => new CardleafView(leaf, this));
		this.addRibbonIcon("layers", "Cardleaf", () => void this.open("decks"));

		const command = (id: string, name: string, callback: () => unknown) =>
			this.addCommand({ id, name, callback: () => void Promise.resolve(callback()).catch(report) });
		command("study", "Study", () => this.open("decks"));
		command("browse", "Browse cards", () => this.open("browse"));
		command("statistics", "Show statistics", () => this.open("stats"));
		command("new-card", "Create card", () => this.newCard());
		command("import-anki", "Import Anki package", () => this.importAnki());
		command("export-anki", "Export Anki package", () => this.exportAnki());

		const fromEditor = (id: string, name: string, run: (editor: Editor, file: TFile | null) => Promise<void>) =>
			this.addCommand({ id, name, editorCallback: (editor, ctx) => void run(editor, ctx.file).catch(report) });
		fromEditor("card-from-selection", "Create card from selection", (e, f) => this.fromSelection(e, f));
		fromEditor("cloze-from-selection", "Create cloze card from selection", (e, f) => this.clozeFromSelection(e, f));
		fromEditor("collect-from-note", "Collect cards from current note", (_, f) => this.collect(f));

		this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
			if (!editor.somethingSelected()) return;
			const item = (title: string, run: () => Promise<void>) =>
				menu.addItem(i => i.setTitle(title).setIcon("layers").onClick(() => void run().catch(report)));
			item("Create card from selection", () => this.fromSelection(editor, info.file));
			item("Create cloze card from selection", () => this.clozeFromSelection(editor, info.file));
		}));

		this.app.workspace.onLayoutReady(() => {
			const changed = (path: string) => {
				if (this.store.contains(path)) for (const view of this.views()) view.refresh();
			};
			this.registerEvent(this.app.vault.on("create", f => changed(f.path)));
			this.registerEvent(this.app.vault.on("modify", f => changed(f.path)));
			this.registerEvent(this.app.vault.on("delete", f => changed(f.path)));
			this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
				changed(file.path);
				changed(oldPath);
				if (file instanceof TFile && file.extension === "md") void this.store.renameSource(oldPath, file.path).catch(report);
			}));
		});
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	private views(): CardleafView[] {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE).map(l => l.view).filter(v => v instanceof CardleafView);
	}

	async open(mode: Mode): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
		if (!leaf) {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
		workspace.setActiveLeaf(leaf, { focus: true });
		if (leaf.view instanceof CardleafView) await leaf.view.show(mode);
	}

	async newCard(draft: Partial<Draft> = {}): Promise<void> {
		const { decks } = await this.store.load();
		new EditorModal(this.app, this, draft, decks, undefined, () => this.views().forEach(v => v.refresh())).open();
	}

	/** Deck and tags suggested by the note a card comes from. */
	private context(file: TFile | null): Partial<Draft> {
		if (!file) return {};
		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const deck = frontmatter?.["cards-deck"];
		return { source: file.path, ...(typeof deck === "string" && deck ? { deck } : {}) };
	}

	private async fromSelection(editor: Editor, file: TFile | null): Promise<void> {
		const selection = editor.getSelection();
		if (!selection.trim()) {
			new Notice("Select the text for the card first.");
			return;
		}
		const { type, front, back, tags } = splitSelection(selection);
		await this.newCard({ ...this.context(file), type, front, back, tags });
	}

	/** Uses the paragraph around the selection as the cloze text. */
	private async clozeFromSelection(editor: Editor, file: TFile | null): Promise<void> {
		const from = editor.getCursor("from");
		const to = editor.getCursor("to");
		if (!editor.somethingSelected()) {
			new Notice("Select the text to hide first.");
			return;
		}
		let first = from.line;
		let last = to.line;
		while (first > 0 && editor.getLine(first - 1).trim() && !/^(#|---)/.test(editor.getLine(first - 1))) first--;
		while (last < editor.lastLine() && editor.getLine(last + 1).trim() && !/^(#|---)/.test(editor.getLine(last + 1))) last++;
		const start = { line: first, ch: 0 };
		const text = editor.getRange(start, { line: last, ch: editor.getLine(last).length });
		let a = editor.posToOffset(from) - editor.posToOffset(start);
		let b = editor.posToOffset(to) - editor.posToOffset(start);
		while (a < b && /\s/.test(text[a])) a++;
		while (b > a && /\s/.test(text[b - 1])) b--;
		const front = findClozes(text).some(c => a < c.end && b > c.start) ? text : wrapCloze(text, a, b).text;
		await this.newCard({ ...this.context(file), type: "cloze", front, back: "" });
	}

	private async collect(file: TFile | null): Promise<void> {
		if (!file) return;
		const found = extractCards(await this.app.vault.cachedRead(file), this.settings.highlightsAsCloze);
		if (!found.length) {
			new Notice("No cards found. Write “front :: back”, a “?” line between question and answer, or a cloze.");
			return;
		}
		const tags = parseTags((this.app.metadataCache.getFileCache(file)?.frontmatter?.tags ?? []).toString());
		for (const c of found) c.tags = [...new Set([...tags, ...c.tags])];
		const { items, decks } = await this.store.load();
		const known = items.filter(i => i.entry.source === file.path);
		const deck = this.context(file).deck ?? known[0]?.deck ?? this.settings.lastDeck;
		new CollectModal(this.app, this, file, found, known, decks, deck).open();
	}

	importAnki(): void {
		const input = createEl("input", { type: "file", attr: { accept: ".apkg,.colpkg" } });
		input.addEventListener("change", () => {
			const file = input.files?.[0];
			if (!file) return;
			const notice = new Notice("Importing…", 0);
			void (async () => {
				const bytes = new Uint8Array(await file.arrayBuffer());
				const { added, updated } = await importApkg(this.app, this.store, bytes);
				new Notice(`Imported: ${added} new, ${updated} updated.`, 8000);
				this.views().forEach(v => v.refresh());
			})().catch(report).finally(() => notice.hide());
		});
		input.click();
	}

	async exportAnki(): Promise<void> {
		const { items } = await this.store.load();
		if (!items.length) {
			new Notice("There are no cards to export.");
			return;
		}
		const { path, missing } = await exportApkg(this.app, this.store, items);
		const warning = missing.length ? `\nMissing files: ${missing.join(", ")}` : "";
		new Notice(`Exported to ${path}${warning}`, 10_000);
	}
}
