// Adapted from era-harness src/core/update/merge.ts. Pure analysis and merge windows only.
import { diffArrays } from "diff"
export type BlockKind = "IF" | "FOR" | "WHILE" | "SELECTCASE" | "DO" | "REPEAT" | "CATCH"

const BLOCK_PAIRS: ReadonlyArray<readonly [BlockKind, string]> = [
	["IF", "ENDIF"],
	["FOR", "NEXT"],
	["WHILE", "WEND"],
	["SELECTCASE", "ENDSELECT"],
	["DO", "LOOP"],
	["REPEAT", "REND"],
	["CATCH", "ENDCATCH"],
]

/** `;[SKIPSTART]` 与 `[SKIPSTART]` 都算（上游 `COUNTER_PUNISHMENT.ERB` 用的是注释掉的形式） */
const SKIP_START = /^[ \t]*;?[ \t]*\[SKIPSTART\]/i
const SKIP_END = /^[ \t]*;?[ \t]*\[SKIPEND\]/i
const DATA_START = /^[ \t]*(PRINTDATAL|PRINTDATA|DATAFORM|STRDATAL|STRDATA)(?![A-Za-z_])/i
const DATA_END = /^[ \t]*(ENDDATAFORM|ENDSTRDATA|ENDDATA)(?![A-Za-z_])/i

const KEYWORD_RE = new Map<string, RegExp>()

/**
 * 行首关键字判定。
 *
 * **必须带「后面不能接标识符字符」的后瞻**：Emuera 的标识符允许日文字符，
 * 实测 `NEXTインデクス値 = ...` 这种变量名会被 `^NEXT\b` 误判成 NEXT 语句
 * （初版就是这么错的：FOR/NEXT 报 1 开 4 闭，实际完全配平）。
 * 用 `\p{L}\p{N}` 覆盖日文/汉字，`\w` 覆盖 ASCII。
 */
function lineStartsWith(line: string, keyword: string): boolean {
	let re = KEYWORD_RE.get(keyword)
	if (!re) {
		re = new RegExp(`^[ \\t]*${keyword}(?![\\w\\p{L}\\p{N}])`, "u")
		KEYWORD_RE.set(keyword, re)
	}
	return re.test(line)
}

/**
 * 去掉「不参与解析」的行，只留真正会被 Emuera 编译的代码行。
 *
 * - `[SKIPSTART] … [SKIPEND]`：整段跳过（含被 `;` 注释掉的形式）。
 * - `PRINTDATA/DATAFORM/STRDATA … END*`：块内是**数据**不是代码，
 *   里面的 `IF` 只是要打印的文字。
 * - `;` 开头的注释行天然不会命中行首关键字，无需额外处理（也因此不会
 *   误伤 `PRINTFORML "a;b"` 这种字符串里的分号）。
 */
export function stripNonCode(text: string): string[] {
	const out: string[] = []
	let skipping = false
	let inData = false
	for (const line of text.split("\n")) {
		if (skipping) {
			if (SKIP_END.test(line)) {
				skipping = false
			}
			continue
		}
		if (SKIP_START.test(line)) {
			skipping = true
			continue
		}
		if (inData) {
			if (DATA_END.test(line)) {
				inData = false
			}
			continue
		}
		if (DATA_START.test(line)) {
			inData = true
			continue
		}
		out.push(line)
	}
	return out
}

const LABEL_RE = /^[ \t]*@([^\s(（:"]+)/
const LOCAL_LABEL_RE = /^[ \t]*\$([^\s(（:"]+)/
/** CALL/JUMP/GOTO/CALLTRAIN 的目标名（第一个参数） */
const CALL_RE = /^[ \t]*(?:TRY)?(?:CALLTRAIN|CALLFORM|CALL|JUMPFORM|JUMP|GOTO)[ \t]+([^\s,()（）]+)/i

export interface ErbStructure {
	/** `@函数名`，去重保序 */
	labels: string[]
	/** `$局部标签`，去重保序 */
	localLabels: string[]
	/** CALL/JUMP/GOTO/CALLTRAIN 的目标名，去重保序 */
	callTargets: string[]
	/** 每类控制流块的「开 − 闭」。允许非 0（上游原版就有非 0 的文件）。 */
	blockDelta: Record<BlockKind, number>
	/** `(` 减 `)` 的数量差，同样只用于相对比较 */
	parenDelta: number
	lineCount: number
}

export function analyzeErb(text: string): ErbStructure {
	const code = stripNonCode(text)
	const labels: string[] = []
	const localLabels: string[] = []
	const callTargets: string[] = []
	const seenLabel = new Set<string>()
	const seenLocal = new Set<string>()
	const seenCall = new Set<string>()
	const blockDelta = {} as Record<BlockKind, number>
	for (const [kind] of BLOCK_PAIRS) {
		blockDelta[kind] = 0
	}
	let parenDelta = 0

	for (const line of code) {
		for (const [kind, close] of BLOCK_PAIRS) {
			if (lineStartsWith(line, kind)) {
				blockDelta[kind]++
			} else if (lineStartsWith(line, close)) {
				blockDelta[kind]--
			}
		}
		const label = LABEL_RE.exec(line)
		if (label && !seenLabel.has(label[1])) {
			seenLabel.add(label[1])
			labels.push(label[1])
		}
		const local = LOCAL_LABEL_RE.exec(line)
		if (local && !seenLocal.has(local[1])) {
			seenLocal.add(local[1])
			localLabels.push(local[1])
		}
		const call = CALL_RE.exec(line)
		if (call) {
			const target = call[1]
			// 变量 / 字符串形式的目标（CALLFORM %FN%, ... / CALLFORM "..."）不做静态判断
			const dynamic = target.startsWith("%") || target.startsWith("@") || target.startsWith('"') || target.includes(":")
			if (!dynamic && !seenCall.has(target)) {
				seenCall.add(target)
				callTargets.push(target)
			}
		}
		for (let i = 0; i < line.length; i++) {
			const ch = line.charCodeAt(i)
			if (ch === 0x28) {
				parenDelta++
			} else if (ch === 0x29) {
				parenDelta--
			}
		}
	}

	return { labels, localLabels, callTargets, blockDelta, parenDelta, lineCount: text.split("\n").length }
}
/** 一处改动在 base 坐标系里的位置，以及它在自己那一侧文本里的切片范围 */
interface Hunk {
	/** base 行区间 [start, end)，纯插入时 start === end */
	start: number
	end: number
	/** 本侧文本里对应的切片起点（含插入行） */
	sliceStart: number
	/** 本侧文本里对应的切片终点（含插入行） */
	sliceEnd: number
}

interface SideAnalysis {
	lines: string[]
	hunks: Hunk[]
}

function analyzeSide(base: string[], other: string[]): SideAnalysis {
	const parts = diffArrays(base, other, { timeout: 2000 })
	if (!parts) throw new Error("差异过大，请拆分合并。")
	const hunks: Hunk[] = []
	let bi = 0
	let oi = 0
	let cur: Hunk | null = null

	for (const part of parts) {
		const len = part.value.length
		if (part.added) {
			if (!cur) {
				cur = { start: bi, end: bi, sliceStart: oi, sliceEnd: oi }
			}
			oi += len
			cur.sliceEnd = oi
			continue
		}
		if (part.removed) {
			if (!cur) {
				cur = { start: bi, end: bi, sliceStart: oi, sliceEnd: oi }
			}
			bi += len
			cur.end = bi
			continue
		}
		if (cur) {
			hunks.push(cur)
			cur = null
		}
		bi += len
		oi += len
	}
	if (cur) {
		hunks.push(cur)
	}
	return { lines: other, hunks }
}

export interface MergeWindow {
	/** base 行区间 [baseStart, baseEnd) */
	baseStart: number
	baseEnd: number
	/** 只有本地改了 / 只有上游改了 / 两边都改了（需模型） */
	kind: "local" | "theirs" | "conflict"
	/** BASE 侧这一段原文 */
	base: string[]
	/** LOCAL 侧这一段 */
	local: string[]
	/** THEIRS 侧这一段 */
	theirs: string[]
}

/**
 * 零长度区间（纯插入）与对方区间**边界重合**也算相交 —— 保守，宁可多问一次。
 * 不这样处理会出现「插入行被两个窗口同时认领」导致重复输出。
 */
function touches(winStart: number, winEnd: number, h: Hunk): boolean {
	const winZero = winStart === winEnd
	const hunkZero = h.start === h.end
	if (winZero && hunkZero) {
		return winStart === h.start
	}
	if (winZero) {
		return h.start <= winStart && winStart <= h.end
	}
	if (hunkZero) {
		return winStart <= h.start && h.start <= winEnd
	}
	return winStart < h.end && h.start < winEnd
}

/**
 * 把两侧改动按 base 坐标对齐，产出窗口序列。
 *
 * 组装规则：窗口内只有一侧改动 → 直接用那一侧；两侧都改 → `conflict`，
 * 需要模型给结果。
 */
export function planMergeWindows(base: string[], local: string[], theirs: string[]): MergeWindow[] {
	const left = analyzeSide(base, local)
	const right = analyzeSide(base, theirs)
	const all: Array<{ hunk: Hunk; side: "local" | "theirs" }> = [
		...left.hunks.map((hunk) => ({ hunk, side: "local" as const })),
		...right.hunks.map((hunk) => ({ hunk, side: "theirs" as const })),
	]
	all.sort((x, y) => x.hunk.start - y.hunk.start || x.hunk.end - y.hunk.end)

	const windows: MergeWindow[] = []
	let winStart = 0
	let winEnd = 0
	let open = false
	let localHunks: Hunk[] = []
	let theirsHunks: Hunk[] = []

	const pushHunk = (side: "local" | "theirs", hunk: Hunk) => {
		if (side === "local") {
			localHunks.push(hunk)
		} else {
			theirsHunks.push(hunk)
		}
	}

	const flush = () => {
		if (!open) {
			return
		}
		const baseText = base.slice(winStart, winEnd)
		// 一侧在窗口内没有改动时，它这一段就是 base 原文
		const localText =
			localHunks.length === 0
				? baseText
				: left.lines.slice(
						localHunks[0].sliceStart - (localHunks[0].start - winStart),
						localHunks[localHunks.length - 1].sliceEnd + (winEnd - localHunks[localHunks.length - 1].end),
					)
		const theirsText =
			theirsHunks.length === 0
				? baseText
				: right.lines.slice(
						theirsHunks[0].sliceStart - (theirsHunks[0].start - winStart),
						theirsHunks[theirsHunks.length - 1].sliceEnd + (winEnd - theirsHunks[theirsHunks.length - 1].end),
					)
		const same = localText.length === theirsText.length && localText.every((s, i) => s === theirsText[i])
		const kind = !same && localHunks.length && theirsHunks.length ? "conflict" : localHunks.length ? "local" : "theirs"
		windows.push({
			baseStart: winStart,
			baseEnd: winEnd,
			kind,
			base: baseText,
			local: localText,
			theirs: theirsText,
		})
		localHunks = []
		theirsHunks = []
	}

	for (const item of all) {
		if (!open) {
			open = true
			winStart = item.hunk.start
			winEnd = item.hunk.end
			pushHunk(item.side, item.hunk)
			continue
		}
		if (touches(winStart, winEnd, item.hunk)) {
			winEnd = Math.max(winEnd, item.hunk.end)
			pushHunk(item.side, item.hunk)
			continue
		}
		flush()
		open = true
		winStart = item.hunk.start
		winEnd = item.hunk.end
		pushHunk(item.side, item.hunk)
	}
	flush()
	return windows
}
export function assemble(base: string[], windows: MergeWindow[], resolved: Map<number, string[]>): string {
	const out: string[] = []
	let cursor = 0
	windows.forEach((win, index) => {
		out.push(...base.slice(cursor, win.baseStart))
		if (win.kind === "local") {
			out.push(...win.local)
		} else if (win.kind === "theirs") {
			out.push(...win.theirs)
		} else {
			out.push(...(resolved.get(index) ?? win.local))
		}
		cursor = win.baseEnd
	})
	out.push(...base.slice(cursor))
	return out.join("\n")
}
