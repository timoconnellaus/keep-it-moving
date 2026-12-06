import { Backlog } from "./Backlog.js";
import { Chat } from "./Chat.js";
import { Floor } from "./Floor.js";
import { Gate } from "./Gate.js";
import { Item } from "./Item.js";
import { parseRoute } from "./logic.js";
import { Session } from "./Session.js";
import { Stage } from "./Stage.js";
import { StageOrder } from "./StageOrder.js";

/** A factory's pages, by address: /f/<factory> and what is under it. */
export function FactoryApp() {
  const route = parseRoute(window.location.pathname);
  if (!route) {
    // An address under /f/ that names no page: the home page has the list.
    window.location.replace("/");
    return null;
  }
  if (route.page === "stages") return <StageOrder factory={route.factory} />;
  if (route.page === "backlog") return <Backlog factory={route.factory} />;
  if (route.page === "chat") return <Chat factory={route.factory} />;
  if (route.page === "stage")
    return <Stage factory={route.factory} stage={route.stage} />;
  if (route.page === "item")
    return <Item factory={route.factory} item={route.item} />;
  if (route.page === "gate")
    return <Gate factory={route.factory} gate={route.gate} />;
  if (route.page === "session")
    return <Session factory={route.factory} session={route.session} />;
  return <Floor factory={route.factory} />;
}
