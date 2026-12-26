/** 翻译 key：由英语语言包的清单导出，缺一条或多一条都是类型错误。 */
import type { MessageKey } from "./messages/en";
export type { MessageKey };

/** 内置的可用界面语言。 */
export type Locale = "en" | "zh-CN" | "zh-TW" | "ko" | "ru";

/** 翻译字符串使用的简单插值参数。 */
export type TranslationParams = Record<string, string | number>;

/** 语言选择菜单显示的一项。 */
export interface LocaleOption {
  id: Locale;
  label: string;
}

/** 取一条文案的函数：key 只能是英语语言包里有的那一个，拼错就是类型错误。 */
export type Translate = (key: MessageKey, params?: TranslationParams) => string;

/** 可注册的语言包定义。 */
export interface LocalePlugin {
  /** 语言包唯一标识。 */
  id: string;
  /** 用于语言选择菜单的显示名称。 */
  label: string;
  /** 以稳定 key 索引的翻译消息。 */
  messages: Record<string, string>;
}
