import { createEmptyCard, fsrs, type Card, type Grade } from "ts-fsrs";

/** FSRS card state as stored in scheduling.json. */
export interface SchedState {
	due: string;
	stability: number;
	difficulty: number;
	scheduled_days: number;
	learning_steps: number;
	reps: number;
	lapses: number;
	/** 0 new, 1 learning, 2 review, 3 relearning */
	state: number;
	last_review?: string;
}

export interface LogEntry {
	t: string;
	key: string;
	/** 1 again, 2 hard, 3 good, 4 easy */
	g: number;
	/** state before the review */
	s: number;
	ms?: number;
}

export interface Limits {
	newPerDay: number;
	reviewsPerDay: number;
	rolloverHour: number;
	burySiblings: boolean;
}

export interface Unit {
	key: string;
	id: string;
	suspended?: boolean;
}

const LEARN_AHEAD_MS = 20 * 60_000;

const toCard = (s: SchedState | undefined, now: Date): Card =>
	s
		? ({ ...s, due: new Date(s.due), last_review: s.last_review ? new Date(s.last_review) : undefined } as Card)
		: createEmptyCard(now);

export function rate(prev: SchedState | undefined, grade: number, now: Date, retention = 0.9, fuzz = true): SchedState {
	const scheduler = fsrs({ request_retention: retention, enable_fuzz: fuzz });
	const { card } = scheduler.next(toCard(prev, now), now, grade as Grade);
	return {
		due: card.due.toISOString(),
		stability: card.stability,
		difficulty: card.difficulty,
		scheduled_days: card.scheduled_days,
		learning_steps: card.learning_steps,
		reps: card.reps,
		lapses: card.lapses,
		state: card.state,
		last_review: card.last_review?.toISOString(),
	};
}

export function intervalLabel(ms: number): string {
	const min = Math.max(1, Math.round(ms / 60_000));
	if (min < 60) return `${min} min`;
	const hours = Math.round(min / 60);
	if (hours < 24) return `${hours} h`;
	const days = Math.round(min / 1440);
	if (days < 31) return `${days} d`;
	if (days < 365) return `${(days / 30.4).toFixed(1)} mo`;
	return `${(days / 365).toFixed(1)} y`;
}

/** Start of the study day containing `now`; a new day begins at `rolloverHour`. */
export function dayStart(now: Date, rolloverHour: number): Date {
	const d = new Date(now);
	d.setHours(rolloverHour, 0, 0, 0);
	if (d > now) d.setDate(d.getDate() - 1);
	return d;
}

export interface Queue<T extends Unit> {
	learning: T[];
	review: T[];
	fresh: T[];
	/** Learning cards that become due later today. */
	later: T[];
}

export function buildQueue<T extends Unit>(
	units: T[],
	states: Record<string, SchedState>,
	log: LogEntry[],
	now: Date,
	limits: Limits,
): Queue<T> {
	const start = dayStart(now, limits.rolloverHour);
	const end = new Date(start);
	end.setDate(end.getDate() + 1);
	const today = log.filter(l => new Date(l.t) >= start);
	let newLeft = limits.newPerDay - today.filter(l => l.s === 0).length;
	let reviewLeft = limits.reviewsPerDay - today.filter(l => l.s === 2).length;

	const seen = new Map<string, string>();
	for (const l of today) seen.set(l.key.slice(0, l.key.lastIndexOf(":")), l.key);
	const taken = new Set<string>();
	const buried = (u: T) => {
		if (!limits.burySiblings) return false;
		const other = seen.get(u.id);
		return taken.has(u.id) || (other !== undefined && other !== u.key);
	};

	const q: Queue<T> = { learning: [], review: [], fresh: [], later: [] };
	const due = (u: T) => (states[u.key] ? +new Date(states[u.key].due) : 0);
	const active = units.filter(u => !u.suspended).sort((a, b) => due(a) - due(b) || a.key.localeCompare(b.key));

	for (const u of active) {
		const s = states[u.key];
		if (s && (s.state === 1 || s.state === 3)) {
			if (due(u) <= +now) q.learning.push(u);
			else if (due(u) < +end) q.later.push(u);
			taken.add(u.id);
		}
	}
	for (const u of active) {
		if (states[u.key]?.state === 2 && due(u) < +end && reviewLeft > 0 && !buried(u)) {
			q.review.push(u);
			taken.add(u.id);
			reviewLeft--;
		}
	}
	for (const u of active) {
		if (!states[u.key]?.state && newLeft > 0 && !buried(u)) {
			q.fresh.push(u);
			taken.add(u.id);
			newLeft--;
		}
	}
	return q;
}

/** Due learning cards first, then reviews, then new cards, then learning cards a few minutes early. */
export function nextUnit<T extends Unit>(q: Queue<T>, states: Record<string, SchedState>, now: Date): T | undefined {
	return (
		q.learning[0] ??
		q.review[0] ??
		q.fresh[0] ??
		q.later.find(u => +new Date(states[u.key].due) <= +now + LEARN_AHEAD_MS)
	);
}
