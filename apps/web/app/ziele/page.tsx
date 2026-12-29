import { GoalsScreen } from '../../components/Meta';
import { SAMPLE_DAILY_GOALS, SAMPLE_SEASON, SAMPLE_WEEKLY_GOALS } from '../../components/meta-sample';

export default function GoalsPage() {
  return <GoalsScreen daily={SAMPLE_DAILY_GOALS} weekly={SAMPLE_WEEKLY_GOALS} season={SAMPLE_SEASON} />;
}
