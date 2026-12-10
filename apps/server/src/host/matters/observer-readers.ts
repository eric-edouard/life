import { clock } from "../../core/clock";
import { defaultObserverReaders } from "../../memory/matters/matter-observer-readers";
import { situationReadingsNow } from "../../personal/personal-add-ons";

/** Matter observer readers with live personal add-on situation refs (`histories` stories) injected from `personal/`. */
export const hostObserverReaders = (now: Date = clock()) =>
  defaultObserverReaders(now, situationReadingsNow().extraLiveOf);
