import { App, Component, Modal, Notice, Setting, debounce } from "obsidian";
import { findClozes, wrapCloze } from "../core/cloze";
import { cleanDeckName, newId, parseTags, type CardType, type Entry } from "../core/model";
import { faces, unitOrds } from "../core/units";
import type CardleafPlugin from "../main";
import type { Item } from "../store";
import { deckSetting, renderMarkdown, report } from "./common";

export interface Draft {
	type: CardType;
	front: string;
	back: string;
	tags: string[];
	deck: string;
	source?: string;
}

export class EditorModal extends Modal {
	private draft: Draft;
	private preview!: HTMLElement;
	private previewOwner = new Component();
	private saving = false;
	private refresh = debounce(() => void this.renderPreview(), 250, true);

	constructor(
		app: App,
		private plugin: CardleafPlugin,
		draft: Partial<Draft>,
		private decks: string[],
		private existing?: Item,
		private onSaved?: () => void,
	) {
		super(app);
		this.draft = existing
			? { ...existing.entry, deck: existing.deck }
			: { type: "basic", front: "", back: "", tags: [], deck: plugin.settings.lastDeck, ...draft };
		this.scope.register(["Mod"], "Enter", () => {
			void this.save(false);
			return false;
		});
	}

	onOpen(): void {
		this.previewOwner.load();
		this.modalEl.addClass("cardleaf-editor");
		this.build();
	}

	onClose(): void {
		this.previewOwner.unload();
		this.contentEl.empty();
	}

	private build(): void {
		const { contentEl, draft } = this;
		contentEl.empty();
		this.titleEl.setText(this.existing ? "Edit card" : "New card");

		new Setting(contentEl).setName("Type").addDropdown(d => d
			.addOptions({ basic: "Basic", reversed: "Basic and reversed", cloze: "Cloze" })
			.setValue(draft.type)
			.onChange(v => {
				draft.type = v as CardType;
				this.build();
			}));
		deckSetting(contentEl, this.decks, draft.deck, v => (draft.deck = v));
		new Setting(contentEl).setName("Tags").addText(t => t
			.setValue(draft.tags.join(" "))
			.onChange(v => (draft.tags = parseTags(v))));

		const cloze = draft.type === "cloze";
		const front = this.field(cloze ? "Text" : "Front", "front");
		if (cloze) {
			const wrap = (reuse: boolean) => {
				const { selectionStart: from, selectionEnd: to } = front;
				if (from === to) {
					new Notice("Select the text to hide first.");
					return;
				}
				const result = wrapCloze(front.value, from, to, reuse);
				front.value = draft.front = result.text;
				front.focus();
				front.setSelectionRange(result.end, result.end);
				this.refresh();
			};
			new Setting(contentEl)
				.setDesc("Select text and hide it. Each number becomes its own card.")
				.addButton(b => b.setButtonText("New cloze").onClick(() => wrap(false)))
				.addButton(b => b.setButtonText("Same number").onClick(() => wrap(true)));
		}
		this.field(cloze ? "Extra (shown with the answer)" : "Back", "back");

		contentEl.createDiv({ cls: "cardleaf-label", text: "Preview" });
		this.preview = contentEl.createDiv({ cls: "cardleaf-preview" });
		void this.renderPreview();

		const buttons = new Setting(contentEl);
		if (draft.source) buttons.setDesc(`Source: ${draft.source}`);
		if (!this.existing) buttons.addButton(b => b.setButtonText("Save and add another").onClick(() => void this.save(true)));
		buttons.addButton(b => b.setButtonText("Save").setCta().onClick(() => void this.save(false)));
		front.focus();
	}

	private field(label: string, key: "front" | "back"): HTMLTextAreaElement {
		this.contentEl.createDiv({ cls: "cardleaf-label", text: label });
		const area = this.contentEl.createEl("textarea", { cls: "cardleaf-input", attr: { rows: "4" } });
		area.value = this.draft[key];
		area.addEventListener("input", () => {
			this.draft[key] = area.value;
			this.refresh();
		});
		const attach = (e: Event, files: FileList | undefined) => {
			if (!files?.length) return;
			e.preventDefault();
			void this.attach(area, [...files]).catch(report);
		};
		area.addEventListener("paste", e => attach(e, e.clipboardData?.files));
		area.addEventListener("drop", e => attach(e, e.dataTransfer?.files));
		return area;
	}

	private async attach(area: HTMLTextAreaElement, files: File[]): Promise<void> {
		const deckPath = this.plugin.store.deckPath(cleanDeckName(this.draft.deck) || "Default");
		for (const file of files) {
			const extension = file.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") ?? "png";
			const name = file.name && file.name !== "image.png" ? file.name : `card-${newId()}.${extension}`;
			const path = await this.app.fileManager.getAvailablePathForAttachment(name, deckPath);
			const created = await this.app.vault.createBinary(path, await file.arrayBuffer());
			const link = "!" + this.app.fileManager.generateMarkdownLink(created, deckPath).replace(/^!/, "");
			area.setRangeText(link, area.selectionStart, area.selectionEnd, "end");
		}
		area.dispatchEvent(new Event("input"));
	}

	private entry(): Entry {
		const { type, front, back, tags, source } = this.draft;
		return {
			id: this.existing?.entry.id ?? newId(),
			type,
			front: front.trim(),
			back: back.trim(),
			tags,
			...(source ? { source } : {}),
			...(this.existing?.entry.suspended ? { suspended: true } : {}),
		};
	}

	private async renderPreview(): Promise<void> {
		const entry = this.entry();
		const path = this.plugin.store.deckPath(cleanDeckName(this.draft.deck) || "Default");
		this.previewOwner.unload();
		this.previewOwner.load();
		this.preview.empty();
		for (const ord of unitOrds(entry)) {
			const { question, answer } = faces(entry, ord);
			const card = this.preview.createDiv({ cls: "cardleaf-preview-card" });
			await renderMarkdown(this.app, question, card.createDiv(), path, this.previewOwner);
			card.createEl("hr");
			await renderMarkdown(this.app, answer, card.createDiv(), path, this.previewOwner);
		}
	}

	private problem(entry: Entry): string | null {
		if (!entry.front) return "The front is empty.";
		if (entry.type === "cloze") return findClozes(entry.front).length ? null : "Mark at least one cloze, for example {{c1::text}}.";
		if (entry.type === "reversed" && !entry.back) return "A reversed card needs a back.";
		return null;
	}

	private async save(another: boolean): Promise<void> {
		if (this.saving) return;
		const entry = this.entry();
		const problem = this.problem(entry);
		if (problem) {
			new Notice(problem);
			return;
		}
		const deck = cleanDeckName(this.draft.deck) || "Default";
		this.saving = true;
		try {
			await this.plugin.store.save(deck, [entry], this.existing?.file);
			this.plugin.settings.lastDeck = deck;
			await this.plugin.saveSettings();
			this.onSaved?.();
			if (!this.existing) new Notice(`Card added to ${deck}.`);
			if (another) {
				this.draft.front = this.draft.back = "";
				if (!this.decks.includes(deck)) this.decks.push(deck);
				this.build();
			} else this.close();
		} catch (error) {
			report(error);
		} finally {
			this.saving = false;
		}
	}
}
