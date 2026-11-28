/**
 * 供应商品牌图标统一入口。
 * 除 magpie 外均来自 lobehub/lobe-icons（MIT）的 icons-static-svg 静态包；
 * magpie.svg 来自官方仓库 yetone/magpie（site/public/img/magpie.svg），
 * workbuddy.svg 来自 WorkBuddy 官网（assets.workbuddy.cn/.../logo.svg，
 * 国内版与国际版共用同一枚圆形渐变 logo）。
 * 已补上 fill="currentColor" 以适配深浅主题。
 * 单色 SVG 本身使用 currentColor 填充，内联渲染后随文本色走；
 * 彩色变体保留品牌原色，深浅主题下都可见。
 */
import bedrockColor from './bedrock-color.svg?raw'
import lingColor from './ling-color.svg?raw'
import anthropic from './anthropic.svg?raw'
import azureColor from './azure-color.svg?raw'
import baseten from './baseten.svg?raw'
import cerebrasColor from './cerebras-color.svg?raw'
import cloudflareColor from './cloudflare-color.svg?raw'
import workersaiColor from './workersai-color.svg?raw'
import deepseekColor from './deepseek-color.svg?raw'
import fireworksColor from './fireworks-color.svg?raw'
import githubcopilot from './githubcopilot.svg?raw'
import geminiColor from './gemini-color.svg?raw'
import vertexaiColor from './vertexai-color.svg?raw'
import groq from './groq.svg?raw'
import huggingfaceColor from './huggingface-color.svg?raw'
import kimiColor from './kimi-color.svg?raw'
import metaColor from './meta-color.svg?raw'
import minimaxColor from './minimax-color.svg?raw'
import mistralColor from './mistral-color.svg?raw'
import moonshot from './moonshot.svg?raw'
import nvidiaColor from './nvidia-color.svg?raw'
import openai from './openai.svg?raw'
import codexColor from './codex-color.svg?raw'
import opencode from './opencode.svg?raw'
import openrouterColor from './openrouter-color.svg?raw'
import qwenColor from './qwen-color.svg?raw'
import pi from './pi.svg?raw'
import togetherColor from './together-color.svg?raw'
import typesafeai from './typesafeai.svg?raw'
import vercel from './vercel.svg?raw'
import xai from './xai.svg?raw'
import xiaomimimo from './xiaomimimo.svg?raw'
import zai from './zai.svg?raw'
import magpie from './magpie.svg?raw'
import workbuddy from './workbuddy.svg?raw'

const PROVIDER_ICON_SVGS: Record<string, string> = {
  'amazon-bedrock': bedrockColor,
  'ant-ling': lingColor,
  anthropic,
  azure: azureColor,
  baseten,
  cerebras: cerebrasColor,
  'cloudflare-ai-gateway': cloudflareColor,
  'cloudflare-workers-ai': workersaiColor,
  deepseek: deepseekColor,
  fireworks: fireworksColor,
  'github-copilot': githubcopilot,
  google: geminiColor,
  'google-vertex': vertexaiColor,
  groq,
  huggingface: huggingfaceColor,
  'kimi-coding': kimiColor,
  meta: metaColor,
  minimax: minimaxColor,
  'minimax-cn': minimaxColor,
  mistral: mistralColor,
  moonshotai: moonshot,
  'moonshotai-cn': moonshot,
  nvidia: nvidiaColor,
  openai,
  'openai-codex': codexColor,
  opencode,
  'opencode-go': opencode,
  openrouter: openrouterColor,
  'qwen-token-plan': qwenColor,
  'qwen-token-plan-cn': qwenColor,
  'qwen-token-plan-individual': qwenColor,
  'qwen-token-plan-individual-cn': qwenColor,
  radius: pi,
  together: togetherColor,
  typesafe: typesafeai,
  'vercel-ai-gateway': vercel,
  xai,
  xiaomi: xiaomimimo,
  'xiaomi-token-plan-ams': xiaomimimo,
  'xiaomi-token-plan-cn': xiaomimimo,
  'xiaomi-token-plan-sgp': xiaomimimo,
  zai,
  'zai-coding-cn': zai,
  magpie,
  workbuddy,
  'workbuddy-ai': workbuddy
}

/** 返回供应商的品牌 SVG 源码；未知供应商（如用户自定义网关）返回 undefined 走字母兜底。 */
export function providerIconSvg(providerId: string): string | undefined {
  return PROVIDER_ICON_SVGS[providerId]
}
