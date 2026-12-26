import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { Join } from "./Join.tsx";
import "./styles.css";

const join = location.pathname.match(/^\/join\/([\w-]+)$/);
createRoot(document.getElementById("root")!).render(<StrictMode>{join ? <Join token={join[1]} /> : <App />}</StrictMode>);
