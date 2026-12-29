import { PickerScreen } from '../../components/Meta';
import { SAMPLE_LOOK } from '../../components/meta-sample';

export default function LookPage() {
  return <PickerScreen screen="look" title="Look" strap="Porträt und Tischfilz" groups={SAMPLE_LOOK} />;
}
