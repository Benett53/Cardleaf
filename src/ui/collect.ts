import { App, Modal, Notice, Setting, TFile } from "obsidian";
import { classify, type Candidate } from "../core/extract";
import { cleanDeckName, newId, type Entry } from "../core/model";
import type CardleafPlugin from "../main";
import type { Item } from "../store";
import { deckSetting, report } from "./common";

/** Review list for the cards found in a note. The note itself stays untouched. */
export class CollectModal extends Modal {
	constructor(
		app: App,
		private plugin: CardleafPlugin,
		private note: TFile,
		private candidates: Candidate[],
		private known: Item[],
		private decks: string[],
		private deck: string,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.modalEl.addClass("cardleaf-editor");
		this.titleEl.setText(`Cards in ${this.note.basename}`);
		deckSetting(contentEl, this.decks, this.deck, v => (this.deck = v));

		const rows = this.candidates.map(candidate => {
			const result = classify(candidate, this.known.map(k => ({ ...k.entry, item: k })));
			return { candidate, ...result, checked: result.status !== "same" };
		});
		const list = contentEl.createDiv({ cls: "cardleaf-candidates" });
		for (const row of rows) {
			const label = list.createEl("label", { cls: "cardleaf-candidate" });
			const box = label.createEl("input", { type: "checkbox" });
			box.checked = row.checked;
			box.disabled = row.status === "same";
			box.addEventListener("change", () => (row.checked = box.checked));
			const text = label.createDiv();
			text.createDiv({ text: row.candidate.front });
			if (row.candidate.back) text.createDiv({ cls: "cardleaf-muted", text: row.candidate.back });
			const status = row.status === "same" ? "already added" : row.status === "changed" ? "updates a card" : row.candidate.type;
			label.createSpan({ cls: "cardleaf-badge", text: status });
		}

		new Setting(contentEl)
			.setDesc("The note is not modified.")
			.addButton(b => b.setButtonText("Add cards").setCta().onClick(() => {
				void this.add(rows.filter(r => r.checked)).catch(report);
			}));
	}

	private async add(rows: { candidate: Candidate; match?: Entry & { item?: Item } }[]): Promise<void> {
		const target = cleanDeckName(this.deck) || "Default";
		const added: Entry[] = [];
		const updated = new Map<string, Entry[]>();
		for (const { candidate, match } of rows) {
			const { type, front, back, tags } = candidate;
			const item = match?.item;
			if (item) {
				const entry = { ...item.entry, type, front, back: type === "cloze" ? item.entry.back : back };
				updated.set(item.deck, [...(updated.get(item.deck) ?? []), entry]);
			} else added.push({ id: newId(), type, front, back, tags, source: this.note.path });
		}
		if (added.length) await this.plugin.store.save(target, added);
		for (const [deck, entries] of updated) await this.plugin.store.save(deck, entries);
		this.plugin.settings.lastDeck = target;
		await this.plugin.saveSettings();
		new Notice(`${added.length} added, ${rows.length - added.length} updated.`);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
