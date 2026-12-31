/**
 * v0.3.7 / T50：跨页面共享的 AnalysisStep 存储。
 *
 * 为什么是 Context 而不是某个页面的 state：
 *   - 向导页（WizardPage）与对话页（ChatPage）都产生分析 step；
 *   - T51 的步骤卡片两处都要展示；
 *   - T52 的「增量上下文」要把两处的 step 一起回灌给 AI；
 *   - T53 的「报告实体」要从同一条列表里勾选步骤导出 Word。
 * 两个页面是兄弟组件且常驻挂载（App 页面保活），跨页面共享只能放在共同的 Provider 里。
 *
 * v0.3.8 / T101：不再"数据集切换就清空"。旧步骤保留展示，但通过 `datasetFingerprint` 判断
 * 是否与当前数据一致（`isStepStale`）；过期步骤默认不进 AI 上下文 / 不进入报告（可显式覆盖）。
 * 这样既不会把旧数据的结果错配给新数据，也不会让用户一导入数据就丢掉历史结果。
 *
 * v0.3.8 / T106：启动时从 `userData/session-v1.json` 恢复 steps（含卡片 / 表 / 图）；
 * 之后自动保存（防抖 500ms）。数据集本身不持久化——恢复后的步骤在数据未重新导入时按 stale 展示，
 * 重新导入同一份数据（指纹一致）即恢复为有效。清空会话由页面的「清空会话」按钮调用 `clearSteps()`。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { useData } from './DataContext'
import type { AnalysisStep, StepPlot } from '../services/analysisSteps'
import { loadSession, patchSession } from '../services/sessionStore'

interface AnalysisStepsValue {
  steps: AnalysisStep[]
  /** 追加一个 step；返回它（便于立刻拿到 id） */
  addStep: (step: AnalysisStep) => AnalysisStep
  /** 局部更新一个 step（例如异步解读完成后回填 interpretation） */
  updateStep: (id: string, patch: Partial<AnalysisStep>) => void
  /** 给某个 step 追加一张图（PlotViewer 生成后调用） */
  appendPlot: (id: string, plot: StepPlot) => void
  removeStep: (id: string) => void
  clearSteps: () => void
  /** 当前数据集指纹（用于 isStepStale；无数据为 null） */
  datasetFingerprint: string | null
  /** 启动时是否已尝试恢复会话（恢复完成前不要触发自动保存） */
  hydrated: boolean
  /** 从上次会话恢复的保存时间（ISO）；没有恢复任何内容则为 null */
  restoredAt: string | null
  /** 上次会话记录的数据集标识（可能对应当前数据，也可能是恢复出来的旧数据） */
  restoredDataset: { name: string; fingerprint: string } | null
}

const AnalysisStepsContext = createContext<AnalysisStepsValue | null>(null)

const AUTOSAVE_DEBOUNCE_MS = 500

export function AnalysisStepsProvider({ children }: { children: ReactNode }) {
  const { dataset, datasetFingerprint } = useData()
  const [steps, setSteps] = useState<AnalysisStep[]>([])
  const [hydrated, setHydrated] = useState(false)
  const [restoredAt, setRestoredAt] = useState<string | null>(null)
  const [restoredDataset, setRestoredDataset] = useState<{ name: string; fingerprint: string } | null>(null)

  // 仅用于避免把未变化的旧步骤再次写盘（首轮 hydration 后由 effect 写一次，无害）
  const stepsRef = useRef<AnalysisStep[]>(steps)
  stepsRef.current = steps

  // ── T106：启动恢复（只恢复 steps；消息由 ChatPage 自行恢复） ─────────────────
  useEffect(() => {
    let cancelled = false
    void loadSession().then((snap) => {
      if (cancelled) return
      if (snap && Array.isArray(snap.steps) && snap.steps.length > 0) {
        setSteps(snap.steps as AnalysisStep[])
        setRestoredAt(snap.savedAt || null)
        setRestoredDataset(snap.dataset ?? null)
      } else if (snap?.dataset) {
        // 没有 steps 但有数据集标识（例如用户刚导入数据就关闭）——保留来处信息
        setRestoredDataset(snap.dataset)
      }
      setHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // ── T106：自动保存（防抖；steps 整体替换；dataset 标识始终随 snapshot 更新） ──
  useEffect(() => {
    if (!hydrated) return
    const timer = setTimeout(() => {
      const payload: { steps: AnalysisStep[]; dataset?: { name: string; fingerprint: string } } = {
        steps: stepsRef.current
      }
      if (dataset && datasetFingerprint) {
        payload.dataset = { name: dataset.dataset?.name ?? '', fingerprint: datasetFingerprint }
      }
      void patchSession(payload).catch(() => {
        /* 自动保存失败不打断分析；主进程保证旧文件不被破坏 */
      })
    }, AUTOSAVE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [hydrated, steps, dataset, datasetFingerprint])

  const addStep = useCallback((step: AnalysisStep): AnalysisStep => {
    setSteps((prev) => [...prev, step])
    return step
  }, [])

  const updateStep = useCallback((id: string, patch: Partial<AnalysisStep>) => {
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)))
  }, [])

  const appendPlot = useCallback((id: string, plot: StepPlot) => {
    setSteps((prev) =>
      prev.map((s) => (s.id === id ? { ...s, plots: [...s.plots, plot] } : s))
    )
  }, [])

  const removeStep = useCallback((id: string) => {
    setSteps((prev) => prev.filter((s) => s.id !== id))
  }, [])

  const clearSteps = useCallback(() => {
    setSteps([])
    setRestoredAt(null)
    setRestoredDataset(null)
  }, [])

  const value = useMemo<AnalysisStepsValue>(
    () => ({
      steps,
      addStep,
      updateStep,
      appendPlot,
      removeStep,
      clearSteps,
      datasetFingerprint,
      hydrated,
      restoredAt,
      restoredDataset
    }),
    [steps, addStep, updateStep, appendPlot, removeStep, clearSteps, datasetFingerprint, hydrated, restoredAt, restoredDataset]
  )

  return <AnalysisStepsContext.Provider value={value}>{children}</AnalysisStepsContext.Provider>
}

export function useAnalysisSteps(): AnalysisStepsValue {
  const ctx = useContext(AnalysisStepsContext)
  if (!ctx) throw new Error('useAnalysisSteps must be used within an AnalysisStepsProvider')
  return ctx
}
