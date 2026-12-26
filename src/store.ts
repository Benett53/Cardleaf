import { App, TFile, normalizePath } from "obsidian";
import { parseDeck, removeEntries, upsertEntries } from "./core/cardfile";
import type { Entry } from "./core/model";
import type { LogEntry, SchedState, Unit } from "./core/schedule";
import { unitKey, unitOrds } from "./core/units";
import type { Settings } from "./settings";

export interface Item {
	entry: Entry;
	deck: string;
	file: TFile;
}

export interface Collection {
	items: Item[];
	decks: string[];
	/** Problems in deck files, for display. */
	warnings: string[];
}

export interface ItemUnit extends Unit {
	item: Item;
	ord: number;
}

export const unitsOf = (items: Item[]): ItemUnit[] =>
	items.flatMap(item => unitOrds(item.entry).map(ord => ({
		item, ord, id: item.entry.id, key: unitKey(item.entry.id, ord), suspended: item.entry.suspended,
	})));

export const inDeck = (deck: string, parent: string) => !parent || deck === parent || deck.startsWith(parent + "/");

/** All reading and writing of the card folder. Nothing outside it is modified. */
export class Store {
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private app: App, private settings: () => Settings) {}

	get folder(): string {
		return normalizePath(this.settings().folder);
	}

	deckPath(deck: string): string {
		return `${this.folder}/${deck}.md`;
	}

	contains(path: string): boolean {
		return path.startsWith(this.folder + "/");
	}

	private serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => {});
		return run;
	}

	async load(): Promise<Collection> {
		await this.queue;
		const files = this.app.vault.getMarkdownFiles().filter(f => this.contains(f.path)).sort((a, b) => a.path.localeCompare(b.path));
		const result: Collection = { items: [], decks: [], warnings: [] };
		const ids = new Set<string>();
		for (const file of files) {
			const deck = file.path.slice(this.folder.length + 1, -3);
			const parsed = parseDeck(await this.app.vault.cachedRead(file));
			result.decks.push(deck);
			for (const line of parsed.errors) result.warnings.push(`${file.path}, line ${line}: card block cannot be read.`);
			for (const { entry } of parsed.blocks) {
				if (ids.has(entry.id)) {
					result.warnings.push(`${file.path}: duplicate card id ${entry.id}, only the first one is used.`);
					continue;
				}
				ids.add(entry.id);
				result.items.push({ entry, deck, file });
			}
		}
		return result;
	}

	async ensureFolder(path: string): Promise<void> {
		let current = "";
		for (const part of path.split("/")) {
			current = current ? `${current}/${part}` : part;
			if (!(await this.app.vault.adapter.exists(current))) await this.app.vault.createFolder(current);
		}
	}

	private async change(path: string, fn: (text: string) => string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) await this.app.vault.process(file, fn);
		else {
			await this.ensureFolder(path.slice(0, path.lastIndexOf("/")));
			await this.app.vault.create(path, fn(""));
		}
	}

	/** Adds or updates entries. `from` is the file that currently holds them, if they move to another deck. */
	save(deck: string, entries: Entry[], from?: TFile): Promise<void> {
		return this.serial(async () => {
			const path = this.deckPath(deck);
			await this.change(path, text => upsertEntries(text, entries));
			if (from && from.path !== path) await this.change(from.path, text => removeEntries(text, entries.map(e => e.id)));
		});
	}

	remove(item: Item): Promise<void> {
		return this.serial(() => this.change(item.file.path, text => removeEntries(text, [item.entry.id])));
	}

	/** Points cards at a renamed source note. */
	async renameSource(from: string, to: string): Promise<void> {
		const { items } = await this.load();
		const byDeck = new Map<string, Entry[]>();
		for (const { entry, deck } of items) {
			if (entry.source !== from) continue;
			byDeck.set(deck, [...(byDeck.get(deck) ?? []), { ...entry, source: to }]);
		}
		for (const [deck, entries] of byDeck) await this.save(deck, entries);
	}

	private get statesPath() {
		return `${this.folder}/scheduling.json`;
	}

	private get logPath() {
		return `${this.folder}/reviews.jsonl`;
	}

	/** Throws on a damaged file so that it is never overwritten with an empty one. */
	private async readStates(): Promise<Record<string, SchedState>> {
		const { adapter } = this.app.vault;
		if (!(await adapter.exists(this.statesPath))) return {};
		try {
			const data = JSON.parse(await adapter.read(this.statesPath));
			if (data?.cards && typeof data.cards === "object") return data.cards;
		} catch {
			// reported below
		}
		throw new Error(`${this.statesPath} is damaged. Repair or move the file, then try again.`);
	}

	async states(): Promise<Record<string, SchedState>> {
		await this.queue;
		return this.readStates();
	}

	/** Reads the current file before changing it, so that changes synced from other devices survive. */
	updateStates(fn: (cards: Record<string, SchedState>) => void): Promise<void> {
		return this.serial(async () => {
			const cards = await this.readStates();
			fn(cards);
			await this.ensureFolder(this.folder);
			await this.app.vault.adapter.write(this.statesPath, JSON.stringify({ version: 1, cards }, null, "\t"));
		});
	}

	async log(): Promise<LogEntry[]> {
		await this.queue;
		const { adapter } = this.app.vault;
		if (!(await adapter.exists(this.logPath))) return [];
		return (await adapter.read(this.logPath)).split("\n").flatMap(line => {
			try {
				const l = JSON.parse(line);
				return l && typeof l.key === "string" ? [l as LogEntry] : [];
			} catch {
				return [];
			}
		});
	}

	appendLog(entry: LogEntry): Promise<void> {
		return this.serial(async () => {
			await this.ensureFolder(this.folder);
			const { adapter } = this.app.vault;
			const line = JSON.stringify(entry) + "\n";
			if (await adapter.exists(this.logPath)) await adapter.append(this.logPath, line);
			else await adapter.write(this.logPath, line);
		});
	}

	removeLog(entry: LogEntry): Promise<void> {
		return this.serial(async () => {
			const lines = (await this.app.vault.adapter.read(this.logPath)).split("\n");
			const at = lines.lastIndexOf(JSON.stringify(entry));
			if (at < 0) return;
			lines.splice(at, 1);
			await this.app.vault.adapter.write(this.logPath, lines.join("\n"));
		});
	}
}
