import type { NimiModelPillIntrinsicProps } from '@nimiplatform/app-shell';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}

export function NimiModelPillSlot({ slot }: { slot: 'rig_image' | 'rig_director' | 'speech' }) {
  if (slot === 'rig_image') return <nimi-model-pill slot-id="rig_image" />;
  if (slot === 'rig_director') return <nimi-model-pill slot-id="rig_director" />;
  return <nimi-model-pill slot-id="speech" />;
}
