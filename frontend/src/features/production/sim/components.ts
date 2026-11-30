// Producer tag data: structure content index (recipe lookup), the
// running progress counter in milli-work (0 = idle, 1000/tick baseline)
// and the unitOutput cycle index (serialized producer state, 0 without unitOutput).
import { defineComponent } from '../../../kernel/index';

export const Producer = defineComponent('frontline_td:production.producer', {
  kind: 'u16',
  progress: 'u32',
  cycle: 'u8',
});
