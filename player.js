(() => {
  // node_modules/@apcr/core-contract/proeven/issue-2/contract.mjs
  var contractVersion = 1;
  var entities = {
    promptDucers: {},
    tracks: { pdId: "promptDucers" },
    batches: { status: ["open", "in_review", "closed"] },
    submissions: { trackId: "tracks", batchId: "batches" },
    reviews: { submissionId: "submissions", curatorId: "curators", result: ["pass", "fail"] },
    curators: {},
    vetoes: { submissionId: "submissions", curatorId: "curators", reason: "text" },
    decisions: { submissionId: "submissions", result: ["accepted", "rejected"], reason: "text" },
    poolEntries: { decisionId: "decisions", status: ["active", "inactive"] },
    obligations: { trackId: "tracks", seconds: "positiveInteger", status: ["open", "fulfilled"] },
    queueEntries: { poolEntryId: "poolEntries", position: "positiveInteger", status: ["queued", "removed"] },
    selections: { queueEntryId: "queueEntries" },
    sponsorships: { trackId: "tracks" },
    boosts: { trackId: "tracks" },
    slots: { selectionId: "selections", obligationId: "obligations" },
    plannedPlays: { slotId: "slots" },
    attemptedPlays: { plannedPlayId: "plannedPlays" },
    confirmedPlays: { attemptedPlayId: "attemptedPlays" }
  };
  var nonemptyText = (value) => typeof value === "string" && value.trim().length > 0;
  function validate(snapshot) {
    if (snapshot.contractVersion !== contractVersion) {
      throw new Error(`Contract version ${contractVersion} required`);
    }
    const ids = /* @__PURE__ */ new Set();
    const indexes = {};
    for (const collection of Object.keys(entities)) {
      if (!Array.isArray(snapshot[collection])) throw new Error(`${collection} must be an array`);
      indexes[collection] = /* @__PURE__ */ new Map();
      for (const row of snapshot[collection]) {
        if (!nonemptyText(row?.id) || row.id.trim() !== row.id || ids.has(row.id)) {
          throw new Error(`Missing or duplicate id in ${collection}: ${row?.id}`);
        }
        ids.add(row.id);
        indexes[collection].set(row.id, row);
      }
    }
    for (const [collection, fields] of Object.entries(entities)) {
      for (const row of snapshot[collection]) {
        for (const [field, rule] of Object.entries(fields)) {
          let valid;
          if (Array.isArray(rule)) valid = rule.includes(row[field]);
          else if (rule === "text") valid = nonemptyText(row[field]);
          else if (rule === "positiveInteger") valid = Number.isSafeInteger(row[field]) && row[field] > 0;
          else valid = indexes[rule].has(row[field]);
          if (!valid) throw new Error(`Invalid field ${collection}.${field} for ${row.id}`);
        }
      }
    }
    for (const entry of snapshot.poolEntries) {
      if (indexes.decisions.get(entry.decisionId).result !== "accepted") {
        throw new Error(`Pool entry ${entry.id} requires an accepted final decision`);
      }
    }
    for (const slot of snapshot.slots) {
      const selection = indexes.selections.get(slot.selectionId);
      const entry = indexes.queueEntries.get(selection.queueEntryId);
      const poolEntry = indexes.poolEntries.get(entry.poolEntryId);
      const decision = indexes.decisions.get(poolEntry.decisionId);
      const submission = indexes.submissions.get(decision.submissionId);
      if (submission.trackId !== indexes.obligations.get(slot.obligationId).trackId) {
        throw new Error(`Slot ${slot.id} references two different tracks`);
      }
    }
    const confirmedAttempts = /* @__PURE__ */ new Set();
    for (const play of snapshot.confirmedPlays) {
      if (confirmedAttempts.has(play.attemptedPlayId)) {
        throw new Error(`Duplicate confirmation for attempt ${play.attemptedPlayId}`);
      }
      confirmedAttempts.add(play.attemptedPlayId);
    }
    return snapshot;
  }

  // packages/player-runtime/m3u-parser.mjs
  function parseM3u(bytes) {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder("windows-1252").decode(bytes);
    }
    let title2;
    const entries = [];
    for (const rawLine of text.split(/\r\n|\n|\r/)) {
      const line = rawLine.trim();
      if (line.startsWith("#EXT-X-")) throw new Error("Use an M3U playlist with audio files. This is an HLS stream.");
      if (line.startsWith("#EXTINF:")) {
        const comma = line.indexOf(",");
        title2 = comma < 0 ? void 0 : line.slice(comma + 1).trim();
        continue;
      }
      if (!line || line.startsWith("#")) continue;
      const isFileUrl = /^file:/i.test(line);
      if (!isFileUrl && /^[a-z][a-z\d+.-]*:/i.test(line) && !/^[a-z]:[\\/]/i.test(line) && !/^https?:/i.test(line)) {
        throw new Error(`Use a local audio file: ${line}`);
      }
      const pathname = isFileUrl ? decodeURIComponent(new URL(line).pathname) : line;
      entries.push({ pathname: pathname.replaceAll("\\", "/"), title: title2 });
      title2 = void 0;
    }
    if (entries.length === 0) throw new Error("The M3U contains no audio files.");
    return entries;
  }

  // packages/player-runtime/schedule.mjs
  var millisecondsInDay = 24 * 60 * 60 * 1e3;
  var broadcastClock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Amsterdam",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3
  });
  function createSchedule(tracks) {
    let end = 0;
    const slots = tracks.map((track) => {
      const duration = Math.round(track.duration * 1e3);
      if (!Number.isSafeInteger(duration) || duration <= 0 || !Number.isFinite(track.duration)) {
        throw new Error("Each track must have a positive, measurable duration.");
      }
      const start2 = end;
      end += duration;
      return { track, start: start2, end };
    });
    const difference = end - millisecondsInDay;
    if (difference !== 0) {
      const adjustment = difference > 0 ? "too long" : "too short";
      throw new Error(`The playlist must be exactly 24 hours. It is ${Math.abs(difference) / 1e3} seconds ${adjustment}.`);
    }
    return function getPosition2(date) {
      const parts = Object.fromEntries(broadcastClock.formatToParts(date).map(({ type, value }) => [type, Number(value)]));
      const elapsed = (parts.hour * 3600 + parts.minute * 60 + parts.second) * 1e3 + parts.fractionalSecond;
      const slot = slots.find(({ end: end2 }) => elapsed < end2);
      return { track: slot.track, offset: (elapsed - slot.start) / 1e3, dayPosition: elapsed / 1e3 };
    };
  }

  // hosting-catalogue.mjs
  function readHostingSchedule({ tracks, playlists }, origin) {
    const playlist = playlists.find(({ id }) => id === "radio-day");
    if (!playlist) throw new Error("Missing radio-day playlist.");
    const byId = new Map(tracks.map(({ id, title: title2, audio: audio2, duration, revoked }) => {
      if (typeof id !== "string" || !id || typeof title2 !== "string" || !title2) {
        throw new Error("Track ID and title are required.");
      }
      if (revoked === true) return [id, { trackId: id, title: title2, duration, revoked }];
      if (typeof audio2 !== "string" || !audio2) throw new Error("Missing audio URL.");
      const url = new URL(audio2, origin);
      if (url.origin !== origin || !["http:", "https:"].includes(url.protocol)) {
        throw new Error("Expected a same-origin HTTP audio URL.");
      }
      return [id, { trackId: id, title: title2, duration, url: url.href }];
    }));
    if (byId.size !== tracks.length) throw new Error("Duplicate track ID.");
    const ordered = playlist.tracks.map((id) => {
      const track = byId.get(id);
      if (!track) throw new Error("Unknown track in radio-day playlist.");
      return track;
    });
    return { tracks: ordered, getPosition: createSchedule(ordered) };
  }

  // player.mjs
  var demo = [
    { title: "Nacht", duration: 8 * 3600, tones: [220, 277, 330, 277] },
    { title: "Overdag", duration: 8 * 3600, tones: [262, 330, 392, 330] },
    { title: "Avond", duration: 8 * 3600, tones: [196, 247, 294, 247] }
  ];
  var title = document.querySelector("#track");
  var time = document.querySelector("#position");
  var button = document.querySelector("#toggle");
  var status = document.querySelector("#status");
  var mode = document.querySelector("#mode");
  var audio = document.querySelector("#audio");
  var standby = document.createElement("audio");
  audio.after(standby);
  var samples = /* @__PURE__ */ new Map();
  var playing = false;
  var activeTrack;
  var preparedTrack;
  var outgoing;
  var getPosition;
  function testTone(track) {
    if (samples.has(track)) return samples.get(track);
    const rate = 8e3;
    const pcmLength = rate * track.tones.length * 2;
    const wave = new DataView(new ArrayBuffer(44 + pcmLength));
    for (const [offset, label] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]]) {
      for (let index = 0; index < label.length; index++) wave.setUint8(offset + index, label.charCodeAt(index));
    }
    wave.setUint32(4, 36 + pcmLength, true);
    wave.setUint32(16, 16, true);
    wave.setUint16(20, 1, true);
    wave.setUint16(22, 1, true);
    wave.setUint32(24, rate, true);
    wave.setUint32(28, rate * 2, true);
    wave.setUint16(32, 2, true);
    wave.setUint16(34, 16, true);
    wave.setUint32(40, pcmLength, true);
    for (const [second, pitch] of track.tones.entries()) {
      for (let frame = 0; frame < rate; frame++) {
        const progress = frame / rate;
        const sample = 1400 * Math.sin(2 * Math.PI * pitch * progress);
        wave.setInt16(44 + (second * rate + frame) * 2, sample, true);
      }
    }
    const url = URL.createObjectURL(new Blob([wave.buffer], { type: "audio/wav" }));
    samples.set(track, url);
    return url;
  }
  function stop(message) {
    playing = false;
    audio.pause();
    outgoing?.pause();
    outgoing = void 0;
    button.textContent = "Afspelen";
    button.setAttribute("aria-pressed", "false");
    status.textContent = message;
  }
  async function start(element, track, offset, previous) {
    const remaining = track.duration - offset;
    element.playbackRate = track.tones ? 1 : Math.max(0.99, remaining / (remaining + 0.05));
    try {
      await element.play();
      if (playing && audio === element && activeTrack === track) {
        previous?.pause();
        outgoing = void 0;
        status.textContent = "Speelt op de actuele plek";
      }
    } catch (error) {
      if (!playing || audio !== element || activeTrack !== track || error.name === "AbortError") return;
      if (previous && error.name === "NotAllowedError") {
        [audio, standby] = [previous, element];
        outgoing = void 0;
        const { track: scheduledTrack, offset: offset2 } = getPosition(/* @__PURE__ */ new Date());
        if (scheduledTrack === track) {
          assignTrack(audio, track);
          audio.currentTime = offset2;
          void start(audio, track, offset2);
        }
        return;
      }
      stop("Het audiobestand kon niet worden afgespeeld. Probeer het opnieuw.");
    }
  }
  function assignTrack(element, track) {
    element.loop = Boolean(track.tones);
    element.src = track.url ?? testTone(track);
  }
  function readMediaDuration(url) {
    return new Promise((resolve, reject) => {
      const probe = document.createElement("audio");
      probe.preload = "metadata";
      probe.onloadedmetadata = () => resolve(probe.duration);
      probe.onerror = () => reject(new Error(`Cannot read audio duration for ${url}.`));
      probe.src = url;
    });
  }
  async function loadTrialCatalogue(playlistUrl) {
    const response = await fetch(new URL("./trial-catalogue.json", playlistUrl), { cache: "no-cache" });
    if (response.status === 404) return /* @__PURE__ */ new Map();
    if (!response.ok) throw new Error("The trial catalogue could not be loaded.");
    const { snapshot, slots } = await response.json();
    validate(snapshot);
    const decisions = new Map(snapshot.decisions.map((decision) => [decision.id, decision]));
    const submissions = new Map(snapshot.submissions.map((submission) => [submission.id, submission]));
    const entries = new Map(snapshot.poolEntries.map((entry) => [entry.id, entry]));
    return new Map(slots.map(({ path, poolEntryId, duration }) => {
      const entry = entries.get(poolEntryId);
      if (!entry) throw new Error("Unknown pool entry in the trial catalogue.");
      const { trackId } = submissions.get(decisions.get(entry.decisionId).submissionId);
      return [new URL(path, playlistUrl).href, { trackId, duration, revoked: entry.status === "inactive" }];
    }));
  }
  async function loadPlaylist() {
    const playlistUrl = new URL("./playlist.m3u", location.href);
    const response = await fetch(playlistUrl, { cache: "no-cache" });
    if (response.status === 404) {
      mode.textContent = "Demo met testtonen \xB7 plaats playlist.m3u naast de player";
      return { tracks: demo, getPosition: createSchedule(demo) };
    }
    if (!response.ok) throw new Error("The M3U playlist could not be loaded.");
    const entries = parseM3u(await response.arrayBuffer());
    const catalogue = await loadTrialCatalogue(playlistUrl);
    const tracks = [];
    for (const entry of entries) {
      if (/^[a-z]:[\\/]/i.test(entry.pathname) || /^file:/i.test(entry.pathname)) {
        throw new Error("Use paths relative to playlist.m3u or HTTP(S) audio URLs.");
      }
      const url = new URL(entry.pathname, playlistUrl).href;
      const record = catalogue.get(url);
      tracks.push({
        ...record,
        title: entry.title || decodeURIComponent(new URL(url).pathname.split("/").at(-1)),
        url: record?.revoked ? void 0 : url,
        duration: record?.duration ?? await readMediaDuration(url)
      });
    }
    mode.textContent = `M3U-dagplaylist \xB7 ${tracks.length} tracks`;
    return { tracks, getPosition: createSchedule(tracks) };
  }
  async function loadHostingPlaylist() {
    mode.textContent = "Backendproef \xB7 fictieve dagplaylist";
    try {
      const response = await fetch("/api/v1/catalog", { cache: "no-store" });
      if (!response.ok) throw new Error(`Catalog response: ${response.status}.`);
      const loaded = readHostingSchedule(await response.json(), location.origin);
      mode.textContent += ` \xB7 ${loaded.tracks.length} slots`;
      return loaded;
    } catch (error) {
      throw new Error("De dagplaylist kon niet worden geladen uit de backend. Vernieuw de pagina om opnieuw te proberen.", { cause: error });
    }
  }
  async function initializePlayer() {
    const backendMode = new URLSearchParams(location.search).has("backend");
    const loaded = await (backendMode ? loadHostingPlaylist() : loadPlaylist());
    getPosition = loaded.getPosition;
    let boundaryTimer;
    function prepare(track) {
      if (outgoing || preparedTrack === track || track.revoked) return;
      standby.preload = "auto";
      assignTrack(standby, track);
      preparedTrack = track;
    }
    function sync(joinBroadcast = false) {
      const now = /* @__PURE__ */ new Date();
      const { track, offset, dayPosition } = getPosition(now);
      title.textContent = track.title;
      if (track.trackId) title.dataset.trackId = track.trackId;
      else delete title.dataset.trackId;
      const clock = new Date(Math.floor(dayPosition) * 1e3).toISOString().slice(11, 19);
      time.textContent = `${clock} \xB7 Amsterdam`;
      button.disabled = Boolean(track.revoked) && !playing;
      clearTimeout(boundaryTimer);
      const remaining = Math.max(1, Math.round((track.duration - offset) * 1e3));
      if (playing) {
        boundaryTimer = setTimeout(sync, remaining);
      }
      if (track.revoked) {
        if (activeTrack) {
          audio.pause();
          audio.removeAttribute("src");
          activeTrack = void 0;
        }
        outgoing?.pause();
        outgoing = void 0;
        status.textContent = "Ingetrokken \xB7 overgeslagen";
        return;
      }
      if (!playing) {
        status.textContent = "Gepauzeerd";
        return;
      }
      const changed = activeTrack !== track;
      if (changed) {
        if (!joinBroadcast && preparedTrack === track && standby.readyState >= 2 && !outgoing) {
          [audio, standby] = [standby, audio];
          outgoing = standby;
          preparedTrack = void 0;
          activeTrack = track;
          const startOffset = offset > 0.05 ? offset : 0;
          if (startOffset > 0) audio.currentTime = startOffset;
          void start(audio, track, startOffset, outgoing);
          return;
        }
        activeTrack = track;
        assignTrack(audio, track);
      }
      if (joinBroadcast || changed) {
        audio.currentTime = track.tones ? offset % track.tones.length : offset;
        void start(audio, track, offset, outgoing);
      }
      if (remaining <= 4e3) prepare(getPosition(new Date(now.getTime() + remaining)).track);
    }
    button.addEventListener("click", () => {
      if (playing) {
        stop("Gepauzeerd");
        return;
      }
      playing = true;
      button.textContent = "Pauzeren";
      button.setAttribute("aria-pressed", "true");
      status.textContent = "Bezig met afspelen\u2026";
      sync(true);
    });
    document.addEventListener("visibilitychange", () => sync());
    setInterval(sync, 200);
    sync();
  }
  initializePlayer().catch((error) => {
    status.textContent = error.message;
  });
})();
