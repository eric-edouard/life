// Life's HTML design system: every design component by its Swift name, each `render(props) → HTML string`. Draw them
// inside an element of class `life-system`, with system.css linked.
import { render as AskCard } from "./DesignSystem/AskCard.js";
import { render as CardNotification } from "./Notifications/CardNotification.js";
import { render as CatalogComponent } from "./DesignSystem/Blocks/CatalogComponent.js";
import { render as CatalogGallery } from "./DesignSystem/Catalog/CatalogGallery.js";
import { render as DocumentBlock } from "./DesignSystem/DocumentBlock.js";
import { render as DraftBlock } from "./LifeUI/DraftBlock.js";
import { render as EdgeView } from "./Edge/EdgeView.js";
import { render as ItemRow } from "./Items/ItemRow.js";
import { render as ItemsBlock } from "./Items/ItemsBlock.js";
import { render as LiveSettingsBlock } from "./Settings/LiveSettingsBlock.js";
import { render as PhraseBlock } from "./DesignSystem/PhraseBlock.js";
import { render as PlaceBlock } from "./DesignSystem/PlaceBlock.js";
import { render as QuestionBlock } from "./DesignSystem/QuestionBlock.js";
import { render as SentLine } from "./DesignSystem/SentLine.js";
import { render as StepsLine } from "./DesignSystem/StepsLine.js";
import { render as TableBlock } from "./DesignSystem/TableBlock.js";
import { render as WhichPersonBlock } from "./DesignSystem/WhichPersonBlock.js";

export {
  AskCard,
  CardNotification,
  CatalogComponent,
  CatalogGallery,
  DocumentBlock,
  DraftBlock,
  EdgeView,
  ItemRow,
  ItemsBlock,
  LiveSettingsBlock,
  PhraseBlock,
  PlaceBlock,
  QuestionBlock,
  SentLine,
  StepsLine,
  TableBlock,
  WhichPersonBlock,
};
