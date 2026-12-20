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
 * 数据集切换时清空 steps：旧数据的结果不能被新数据的分析/报告引用
 * （否则会出现"报告里是 A 数据的表，页头写 B 数据"的静默错配——类似 v0.3.2 的变量角色错配）。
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
}

const AnalysisStepsContext = createContext<AnalysisStepsValue | null>(null)

export function AnalysisStepsProvider({ children }: { children: ReactNode }) {
  const { dataset } = useData()
  const [steps, setSteps] = useState<AnalysisStep[]>([])
  // 首次挂载（dataset=null）不触发清空；之后 dataset 引用变化才清空
  const prevDatasetRef = useRef<unknown>(dataset)

  useEffect(() => {
    if (prevDatasetRef.current !== dataset) {
      prevDatasetRef.current = dataset
      setSteps([])
    }
  }, [dataset])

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

  const clearSteps = useCallback(() => setSteps([]), [])

  const value = useMemo<AnalysisStepsValue>(
    () => ({ steps, addStep, updateStep, appendPlot, removeStep, clearSteps }),
    [steps, addStep, updateStep, appendPlot, removeStep, clearSteps]
  )

  return <AnalysisStepsContext.Provider value={value}>{children}</AnalysisStepsContext.Provider>
}

export function useAnalysisSteps(): AnalysisStepsValue {
  const ctx = useContext(AnalysisStepsContext)
  if (!ctx) throw new Error('useAnalysisSteps must be used within an AnalysisStepsProvider')
  return ctx
}
