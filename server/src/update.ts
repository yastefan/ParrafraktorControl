// Update of the Pi from the Stream Deck (system menu): starts "parrafraktor update" (pi/parrafraktor),
// which runs by itself across reboots – protection off, own Wi-Fi off, apt, git pull, build,
// protection on, own Wi-Fi on.
//
// The service may not do that itself. pi/setup.sh installs a small helper owned by root outside the
// repository (/usr/local/sbin/parrafraktor-update-start, from pi/update-start.sh) and a sudoers rule
// for exactly that helper with the argument "start". Only with the network menu (--net-code).
//
// The state comes from the files the update writes on the data partition (KEY=value, shell-quoted):
//   state  an update is in progress
//   last   result of the last update
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { errorText, log } from "./log.js";

const execute = promisify(execFile);

export interface UpdateState {
  running: boolean;     // state file present: an update is in progress
  phase: string;        // U_PHASE, e.g. working
  result: string;       // U_RESULT of the last one: ok / failed
  finished: string;     // U_FINISHED, "2026-12-01 10:00:00"
  error: string;        // U_ERROR
  newRev: string;       // U_NEW_REV
}

export interface Updater {
  readonly available: boolean;   // helper installed
  readonly starting: boolean;
  readonly message: string;      // result of the last start, e.g. an error
  readonly state: UpdateState | null;
  readonly version: string;      // short git revision of the running server
  refresh(): void;
  start(): Promise<void>;
}

// Undo bash's printf %q for display: $'…' and backslash escapes. Good enough for messages.
const unquote = (v: string): string => {
  if (v.startsWith("$'") && v.endsWith("'")) v = v.slice(2, -1).replace(/\\n/g, " ").replace(/\\t/g, " ");
  else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
  return v.replace(/\\(.)/g, "$1");
};

export function parseUpdateFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^(U_[A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) values[m[1]!] = unquote(m[2]!);
  }
  return values;
}

export function readUpdateState(dir: string): UpdateState | null {
  const read = (name: string): Record<string, string> | null => {
    try {
      return parseUpdateFile(readFileSync(join(dir, name), "utf8"));
    } catch {
      return null;
    }
  };
  const running = read("state");
  const v = running ?? read("last");
  if (!v) return null;
  return {
    running: running !== null,
    phase: v.U_PHASE ?? "",
    result: running ? "" : v.U_RESULT ?? "",
    finished: v.U_FINISHED ?? "",
    error: v.U_ERROR ?? "",
    newRev: v.U_NEW_REV ?? "",
  };
}

export interface UpdaterOptions {
  command: string;   // helper, called via sudo with "start"
  dir: string;       // state directory of the update (on the data partition)
  repo: string;      // repository of the running server, for the version
}

export class UpdaterPi implements Updater {
  private _starting = false;
  private _message = "";
  private _state: UpdateState | null = null;
  private _version = "";

  constructor(private readonly o: UpdaterOptions) {
    this.refresh();
    void execute("git", ["-C", o.repo, "rev-parse", "--short", "HEAD"]).then(
      (r) => { this._version = r.stdout.trim(); },
      () => {},
    );
  }

  get available(): boolean { return existsSync(this.o.command); }
  get starting(): boolean { return this._starting; }
  get message(): string { return this._message; }
  get state(): UpdateState | null { return this._state; }
  get version(): string { return this._version; }

  refresh(): void {
    this._state = readUpdateState(this.o.dir);
  }

  async start(): Promise<void> {
    this.refresh();
    if (this._starting || this._state?.running) return;
    this._starting = true;
    this._message = "";
    log("update", "started from the Stream Deck");
    try {
      // Turning the protection off takes a moment; then the Pi reboots and this process ends
      await execute("sudo", ["-n", this.o.command, "start"], { timeout: 300_000 });
      this._message = "started";
    } catch (e) {
      const text = (e as { stderr?: string }).stderr?.trim().split("\n").pop() || errorText(e);
      this._message = `error: ${text}`;
      log("update", `start failed: ${text}`);
    } finally {
      this._starting = false;
      this.refresh();
    }
  }
}

// Only together with the network menu (pi/setup.sh --net-code installs both)
export function updaterFromEnv(env: NodeJS.ProcessEnv = process.env): Updater {
  return new UpdaterPi({
    command: env.PARRAFRAKTOR_UPDATE_HELPER || "/usr/local/sbin/parrafraktor-update-start",
    dir: env.PARRAFRAKTOR_UPDATE_DIR || "/daten/.parrafraktor-update",
    repo: process.cwd(),
  });
}
