/**
 * D07（v0.3.7）：把 `parser.*` 文案交给当前语言的 i18next 实例翻译。
 *
 * `resultParser.ts` 刻意不直接 import i18n（它是被大量纯逻辑测试引用的纯函数）；
 * 调用方通过 `parseROutput(output, parserTranslator)` 注入即可让表题 / 表头 / 表注 /
 * 诊断文案跟随界面语言。不传 translator 时解析器回退到内置中文（既有测试不受影响）。
 */
import i18n from '../i18n'
import type { ParserTranslator } from './resultParser'

export const parserTranslator: ParserTranslator = (key, params) =>
  String(i18n.t(key, params as Record<string, unknown>))
