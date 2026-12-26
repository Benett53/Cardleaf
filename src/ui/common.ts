import { App, Component, MarkdownRenderer, Modal, Notice, Setting } from "obsidian";

export function renderMarkdown(app: App, markdown: string, el: HTMLElement, sourcePath: string, owner: Component): Promise<void> {
	el.addClass("markdown-rendered");
	return MarkdownRenderer.render(app, markdown, el, sourcePath, owner);
}

export function report(error: unknown): void {
	console.error(error);
	new Notice(`Cardleaf: ${error instanceof Error ? error.message : String(error)}`, 10_000);
}

export class ConfirmModal extends Modal {
	constructor(app: App, private message: string, private action: string, private onConfirm: () => void) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.createEl("p", { text: this.message });
		new Setting(this.contentEl)
			.addButton(b => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton(b => b.setButtonText(this.action).setWarning().onClick(() => {
				this.close();
				this.onConfirm();
			}));
	}
}

/** Text input with the existing deck names as suggestions. */
export function deckSetting(container: HTMLElement, decks: string[], value: string, onChange: (v: string) => void): Setting {
	const id = `cardleaf-decks-${Math.random().toString(36).slice(2)}`;
	const list = container.createEl("datalist", { attr: { id } });
	for (const deck of decks) list.createEl("option", { value: deck });
	return new Setting(container)
		.setName("Deck")
		.setDesc("Use / for subdecks.")
		.addText(t => {
			t.inputEl.setAttr("list", id);
			t.setValue(value).onChange(onChange);
		});
}
