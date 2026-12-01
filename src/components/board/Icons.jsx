/* Board icons come from Phosphor (https://phosphoricons.com). Bold weight to match the board's type. */
import {
  AirplaneTilt, Bed as PBed, Car as PCar, CaretDown, CaretLeft, CaretRight, Check, CheckCircle, Cloud, CloudRain,
  CloudSun, Cow as PCow, MapPin, Play as PPlay, Plus as PPlus, SlidersHorizontal, Snowflake, SquaresFour, Sun,
  Timer as PTimer, Train as PTrain, Warning, X,
} from '@phosphor-icons/react';

const make = (Icon, base = {}) => function BoardIcon(props) {
  return <Icon weight="bold" aria-hidden="true" {...base} {...props} />;
};

export const Tick = make(Check, { color: 'var(--on)' });
export const DoneCircle = make(CheckCircle, { weight: 'duotone' });
export const Chevron = make(CaretDown);
export const Right = make(CaretRight);
export const Left = make(CaretLeft);
export const Play = make(PPlay, { weight: 'fill' });
export const Plus = make(PPlus);
export const Close = make(X);
export const Timer = make(PTimer);
export const Plane = make(AirplaneTilt, { weight: 'fill' });
export const Warn = make(Warning);
export const Snow = make(Snowflake);
export const Bed = make(PBed);
export const Car = make(PCar);
export const Train = make(PTrain);
export const Pin = make(MapPin);
export const HomeIcon = make(SquaresFour);
export const Cow = make(PCow);
export const Sliders = make(SlidersHorizontal);

export const WX = {
  sun: make(Sun, { weight: 'fill', color: 'var(--warn)' }),
  cloud: make(Cloud, { weight: 'fill', color: 'var(--muted)' }),
  partly: make(CloudSun, { weight: 'fill', color: 'var(--warn)' }),
  rain: make(CloudRain, { weight: 'fill', color: 'var(--ahead)' }),
};
