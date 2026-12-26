import { dayStart, type LogEntry, type SchedState, type Unit } from "./schedule";

export interface Stats {
	total: number;
	counts: { new: number; learning: number; review: number; suspended: number };
	/** Oldest first, the last element is today. */
	history: number[];
	/** The first element is today and includes overdue cards. */
	forecast: number[];
	/** Share of review-state answers in the last 30 days that were not "again". */
	retention: number | null;
	streak: number;
}

export function computeStats(
	units: Unit[],
	states: Record<string, SchedState>,
	log: LogEntry[],
	now: Date,
	rolloverHour: number,
	days = 30,
): Stats {
	const today = dayStart(now, rolloverHour);
	const offset = (date: Date) => Math.round((+dayStart(date, rolloverHour) - +today) / 86_400_000);
	const stats: Stats = {
		total: units.length,
		counts: { new: 0, learning: 0, review: 0, suspended: 0 },
		history: new Array<number>(days).fill(0),
		forecast: new Array<number>(days).fill(0),
		retention: null,
		streak: 0,
	};
	for (const u of units) {
		const s = states[u.key];
		if (u.suspended) stats.counts.suspended++;
		else if (!s?.state) stats.counts.new++;
		else {
			stats.counts[s.state === 2 ? "review" : "learning"]++;
			const day = Math.max(0, offset(new Date(s.due)));
			if (day < days) stats.forecast[day]++;
		}
	}
	let reviews = 0;
	let passed = 0;
	const studied = new Set<number>();
	for (const l of log) {
		const day = offset(new Date(l.t));
		studied.add(day);
		if (day > 0 || day <= -days) continue;
		stats.history[days - 1 + day]++;
		if (l.s === 2) {
			reviews++;
			if (l.g > 1) passed++;
		}
	}
	if (reviews) stats.retention = passed / reviews;
	for (let day = studied.has(0) ? 0 : -1; studied.has(day); day--) stats.streak++;
	return stats;
}
