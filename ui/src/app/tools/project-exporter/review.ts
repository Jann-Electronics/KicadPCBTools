import { Bridge } from '../../core/bridge';
import { Finding } from '../../core/warnings';

export async function review(bridge: Bridge): Promise<Finding[]> {
  const angle = await bridge.call<number>('board-rotate', 'angle');
  return angle ? [{ key: `turned ${angle}`, text: `The board is turned ${angle}° from home, and the files would come out turned.` }] : [];
}
