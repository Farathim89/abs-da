// SPDX-License-Identifier: GPL-3.0-or-later
// The folder version's update, last step. ABS-DA starts this with its own program — the new
// copy it has just unpacked into abs-da-data\update\unpacked, run as plain Node
// (ELECTRON_RUN_AS_NODE=1) — and then closes. This waits until ABS-DA has really closed,
// puts the new files in the folder (only the app's own files: abs-da-data and anything else
// you keep there stay) and starts ABS-DA again.
// No PowerShell and no script host: security programs treat a hidden PowerShell with an
// encoded command as an attack, stopped the update that way and deleted the files it was
// writing.
// Never without a working app: each old file is set aside (abs-da-data\update\backup) before
// the new one is copied in, and if anything fails every old file is put back and the old
// version is started again. What happened goes to abs-da-data\update-log.txt.
// While it works, abs-da-data\update\updating holds its process id (ABS-DA waits for that
// sign of life before it closes).
"use strict";
process.noAsar = true;   // an .asar is a plain file to copy here
let fs;
try { fs = require("original-fs"); } catch { fs = require("fs"); }
const path = require("path");

const jobFile = process.argv[2];
let job;
try { job = JSON.parse(fs.readFileSync(jobFile, "utf8")); } catch { process.exit(1); }   // (the app gave up waiting and took it back)
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const log = (text) => { try { fs.appendFileSync(job.log, `${new Date().toISOString()} ${text}\n`); } catch {} };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
// A program that still runs can't be opened for writing.
const free = (file) => { try { fs.closeSync(fs.openSync(file, "r+")); return true; } catch (e) { return e.code === "ENOENT"; } };
const msg = (e) => (e && (e.message || e.code)) || String(e);

// Files can stay busy for a moment (the app's last helper processes closing, a virus scan).
function retry(what) {
  for (let i = 0; ; i++) {
    try { return what(); } catch (e) {
      if (i >= 30 || !["EBUSY", "EPERM", "EACCES"].includes(e.code)) throw e;
      sleep(1000);
    }
  }
}
// Every file in the new copy, as paths relative to it.
function listFiles(dir, rel = "", out = []) {
  for (const item of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, item.name);
    if (item.isDirectory()) listFiles(dir, r, out);
    else out.push(r);
  }
  return out;
}
function moveAside(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { retry(() => fs.renameSync(from, to)); } catch (e) {
    if (e.code !== "EXDEV") throw e;   // (abs-da-data on another drive: copy, then remove)
    retry(() => fs.copyFileSync(from, to));
    retry(() => fs.unlinkSync(from));
  }
}

let restart = job.restart;
try { fs.writeFileSync(job.marker, String(process.pid)); } catch {}
try {
  log(`folder: waiting for ABS-DA ${job.from} to close (${job.dest})`);
  for (let i = 0; i < 240 && (alive(job.pid) || !free(job.exe)); i++) sleep(500);
  if (alive(job.pid) || !free(job.exe)) {
    restart = false;   // (it is still open: nothing to start)
    throw new Error("ABS-DA is still running; nothing was changed");
  }
  const exeName = path.basename(job.exe).toLowerCase();
  const files = listFiles(job.src).filter((r) => r.split(path.sep)[0].toLowerCase() !== job.data.toLowerCase());
  if (!files.some((r) => r.toLowerCase() === exeName) || !files.some((r) => r.toLowerCase() === path.join("resources", "app.asar"))) {
    throw new Error("the new files are missing; nothing was changed");
  }
  log(`folder: putting in ${files.length} files of ABS-DA ${job.to}`);
  const done = [];   // { rel, had }: the files touched so far
  try {
    for (const rel of files) {
      const to = path.join(job.dest, rel), keep = path.join(job.backup, rel);
      const had = fs.existsSync(to);
      if (had) moveAside(to, keep);
      done.push({ rel, had });
      fs.mkdirSync(path.dirname(to), { recursive: true });
      retry(() => fs.copyFileSync(path.join(job.src, rel), to));
      if (fs.statSync(to).size !== fs.statSync(path.join(job.src, rel)).size) throw new Error(`the copy of ${rel} is incomplete`);
    }
  } catch (e) {
    log(`folder: couldn't put in the new files (${msg(e)}); putting the old version back`);
    let missing = 0;
    for (const { rel, had } of done.reverse()) {
      const to = path.join(job.dest, rel), keep = path.join(job.backup, rel);
      try {
        retry(() => fs.rmSync(to, { force: true }));
        if (had) moveAside(keep, to);
      } catch (e2) { missing++; log(`folder: couldn't put back ${rel}: ${msg(e2)}`); }
    }
    // (a file that couldn't be put back stays in the backup; ABS-DA never removes that one)
    if (missing) { try { fs.writeFileSync(path.join(job.backup, job.keepNote || "KEEP - files of the old version.txt"),`${missing} file(s) of ABS-DA ${job.from} could not be put back; they are in this folder.\n`); } catch {} }
    log(missing ? `folder: ${missing} old file(s) couldn't be put back; they are in ${job.backup}` : `folder: the old version is back (${done.length} files)`);
    throw new Error("nothing was changed");
  }
  log(`folder: done, ABS-DA ${job.to} is in place`);
  try { fs.rmSync(job.backup, { recursive: true, force: true }); } catch {}
} catch (e) {
  log("folder: update failed: " + msg(e));
} finally {
  if (restart) {
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = require("child_process").spawn(job.exe, job.args || [], { detached: true, stdio: "ignore", cwd: job.dest, env });
      child.on("error", () => {});
      child.unref();
      log(child.pid ? "folder: started ABS-DA again" : "folder: couldn't start ABS-DA again");
    } catch (e) { log("folder: couldn't start ABS-DA again: " + msg(e)); }
  }
  try { fs.unlinkSync(job.marker); } catch {}
  try { fs.unlinkSync(jobFile); } catch {}
}
