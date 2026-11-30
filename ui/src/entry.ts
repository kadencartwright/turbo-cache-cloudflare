import { Runtime } from "foldkit";
import "./styles.css";
import { init, Message, Model, update } from "./main.ts";
import { view } from "./view.ts";

Runtime.run(
  Runtime.makeApplication({
    Model,
    init,
    update,
    view,
    container: document.getElementById("root"),
    ...(import.meta.env.DEV ? { devTools: { Message } } : {}),
  }),
);
