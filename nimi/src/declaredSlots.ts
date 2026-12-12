import type { NimiDeclaredAiSlot } from '@nimiplatform/app-shell';

export type StudioLocale = 'en' | 'zh-CN' | 'zh-TW' | 'ja' | 'ko';

type SlotCopy = {
  readonly imageLabel: string;
  readonly imageDescription: string;
  readonly directorLabel: string;
  readonly directorDescription: string;
  readonly speechLabel: string;
  readonly speechDescription: string;
};

const copyByLocale: Record<StudioLocale, SlotCopy> = {
  en: {
    imageLabel: 'Character layer images',
    imageDescription: 'Generates PNG character layers or a single layered SVG from reference artwork.',
    directorLabel: 'Visual rig director',
    directorDescription: 'Optional vision and tool-calling model for planning, editing and reviewing four poses.',
    speechLabel: 'Character voice',
    speechDescription: 'Synthesizes speech for lip sync.',
  },
  'zh-CN': {
    imageLabel: '角色绘制画师',
    imageDescription: '基于参考立绘生成透明 PNG 分层或单张可动 SVG 矢量角色。',
    directorLabel: '视觉绑定导演',
    directorDescription: '可选的看图与工具模型，用于规划分层、精修与四姿态审图。',
    speechLabel: '角色语音',
    speechDescription: '合成角色语音并驱动口型同步。',
  },
  'zh-TW': {
    imageLabel: '角色繪製畫師',
    imageDescription: '依參考立繪生成透明 PNG 分層或單張可動 SVG 向量角色。',
    directorLabel: '視覺綁定導演',
    directorDescription: '選用的看圖與工具模型，用於規劃分層、精修與四姿態審圖。',
    speechLabel: '角色語音',
    speechDescription: '合成角色語音並驅動口型同步。',
  },
  ja: {
    imageLabel: 'キャラクター描画アーティスト',
    imageDescription: '参照イラストから透過 PNG レイヤーまたは単一の可動 SVG を生成します。',
    directorLabel: 'リグディレクター',
    directorDescription: 'レイヤー計画・編集・4 ポーズ確認用の任意ビジョン／ツールモデル。',
    speechLabel: 'キャラクター音声',
    speechDescription: 'リップシンク用の音声を合成します。',
  },
  ko: {
    imageLabel: '캐릭터 레이어 아티스트',
    imageDescription: '참조 일러스트로 투명 PNG 레이어 또는 단일 가동 SVG 캐릭터를 생성합니다.',
    directorLabel: '비주얼 리깅 디렉터',
    directorDescription: '레이어 계획, 수정 및 4포즈 검수용 선택 비전·도구 모델입니다.',
    speechLabel: '캐릭터 음성',
    speechDescription: '립싱크용 음성을 합성합니다.',
  },
};

export function buildDeclaredAiSlots(locale: StudioLocale): readonly NimiDeclaredAiSlot[] {
  const c = copyByLocale[locale] ?? copyByLocale.en;
  return Object.freeze([
    Object.freeze({
      slotId: 'rig_image',
      capabilityContract: 'image.generate',
      label: c.imageLabel,
      description: c.imageDescription,
      required: false,
    }),
    Object.freeze({
      slotId: 'rig_director',
      capabilityContract: 'text.generate',
      label: c.directorLabel,
      description: c.directorDescription,
      required: false,
    }),
    Object.freeze({
      slotId: 'speech',
      capabilityContract: 'audio.synthesize',
      label: c.speechLabel,
      description: c.speechDescription,
      required: false,
    }),
  ]);
}
