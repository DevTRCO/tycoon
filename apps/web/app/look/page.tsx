import { PickerScreen } from '../../components/Meta';
import { en } from '../../components/strings';

export default function LookPage() {
  return <PickerScreen screen="look" title={en.lookTitle} strap={en.lookStrap} kinds={['avatar', 'cardBack', 'cardFace', 'table']} />;
}
