import { app, config } from "./app.js";
const port = config(process.env);
app(() => ({ ready: false, active: 0, queued: 0, capacity: 0 })).listen(port);
