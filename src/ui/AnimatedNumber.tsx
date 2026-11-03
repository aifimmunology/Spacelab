import { useAnimatedNumber } from './motion';

// A count that rolls up/down to its new value instead of jumping.
export default function AnimatedNumber({ value }: { value: number }) {
  return <>{useAnimatedNumber(value).toLocaleString()}</>;
}
