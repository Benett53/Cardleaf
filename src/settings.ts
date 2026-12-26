import { App, PluginSettingTab, Setting } from "obsidian";
import type CardleafPlugin from "./main";

export interface Settings {
	folder: string;
	newPerDay: number;
	reviewsPerDay: number;
	retention: number;
	rolloverHour: number;
	burySiblings: boolean;
	highlightsAsCloze: boolean;
	lastDeck: string;
}

export const DEFAULTS: Settings = {
	folder: "Cardleaf",
	newPerDay: 20,
	reviewsPerDay: 200,
	retention: 0.9,
	rolloverHour: 4,
	burySiblings: true,
	highlightsAsCloze: true,
	lastDeck: "Default",
};

export class CardleafSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: CardleafPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl, plugin } = this;
		const s = plugin.settings;
		containerEl.empty();
		const save = () => plugin.saveSettings();

		new Setting(containerEl)
			.setName("Card folder")
			.setDesc("Decks, review history and imported media are stored here. Existing files are not moved when you change it.")
			.addText(t => t.setValue(s.folder).onChange(async v => {
				const folder = v.split("/").map(p => p.trim()).filter(p => p && !p.startsWith(".")).join("/");
				s.folder = folder || DEFAULTS.folder;
				await save();
			}));
		const number = (name: string, desc: string, key: "newPerDay" | "reviewsPerDay" | "rolloverHour", max: number) =>
			new Setting(containerEl).setName(name).setDesc(desc).addText(t => {
				t.inputEl.type = "number";
				t.setValue(String(s[key])).onChange(async v => {
					const n = Math.round(Number(v));
					if (v !== "" && n >= 0 && n <= max) {
						s[key] = n;
						await save();
					}
				});
			});
		number("New cards per day", "Across all decks.", "newPerDay", 9999);
		number("Reviews per day", "Across all decks.", "reviewsPerDay", 99999);
		number("Next day starts at", "Hour of the day, 0 to 23.", "rolloverHour", 23);
		new Setting(containerEl)
			.setName("Desired retention")
			.setDesc("Target probability of recalling a card when it is due. Higher values mean more reviews.")
			.addSlider(sl => sl.setLimits(0.75, 0.97, 0.01).setValue(s.retention).setDynamicTooltip().onChange(async v => {
				s.retention = v;
				await save();
			}));
		new Setting(containerEl)
			.setName("Bury siblings")
			.setDesc("Show only one card of the same entry per day.")
			.addToggle(t => t.setValue(s.burySiblings).onChange(async v => {
				s.burySiblings = v;
				await save();
			}));
		new Setting(containerEl)
			.setName("Collect highlights as cloze cards")
			.setDesc("When collecting cards from a note, treat ==highlighted== text as a cloze.")
			.addToggle(t => t.setValue(s.highlightsAsCloze).onChange(async v => {
				s.highlightsAsCloze = v;
				await save();
			}));
	}
}
