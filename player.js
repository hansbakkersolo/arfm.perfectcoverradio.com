function parseM3u(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }

  let title;
  const entries = [];
  for (const rawLine of text.split(/\r\n|\n|\r/)) {
    const line = rawLine.trim();
    if (line.startsWith('#EXT-X-')) throw new Error('Use an M3U playlist with audio files. This is an HLS stream.');
    if (line.startsWith('#EXTINF:')) {
      const comma = line.indexOf(',');
      title = comma < 0 ? undefined : line.slice(comma + 1).trim();
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const isFileUrl = /^file:/i.test(line);
    if (!isFileUrl && /^[a-z][a-z\d+.-]*:/i.test(line) && !/^[a-z]:[\\/]/i.test(line)
      && !/^https?:/i.test(line)) {
      throw new Error(`Use a local audio file: ${line}`);
    }
    const pathname = isFileUrl ? decodeURIComponent(new URL(line).pathname) : line;
    entries.push({ pathname: pathname.replaceAll('\\', '/'), title });
    title = undefined;
  }
  if (entries.length === 0) throw new Error('The M3U contains no audio files.');
  return entries;
}

const millisecondsInDay = 24 * 60 * 60 * 1000;
const broadcastClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Amsterdam',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
});

function createSchedule(tracks) {
  let end = 0;
  const slots = tracks.map((track) => {
    const duration = Math.round(track.duration * 1000);
    if (!Number.isSafeInteger(duration) || duration <= 0 || !Number.isFinite(track.duration)) {
      throw new Error('Each track must have a positive, measurable duration.');
    }
    const start = end;
    end += duration;
    return { track, start, end };
  });
  const difference = end - millisecondsInDay;
  if (difference !== 0) {
    const adjustment = difference > 0 ? 'too long' : 'too short';
    throw new Error(`The playlist must be exactly 24 hours. It is ${Math.abs(difference) / 1000} seconds ${adjustment}.`);
  }

  return function getPosition(date) {
    const parts = Object.fromEntries(broadcastClock.formatToParts(date)
      .map(({ type, value }) => [type, Number(value)]));
    const elapsed = (parts.hour * 3600 + parts.minute * 60 + parts.second) * 1000 + parts.fractionalSecond;
    const slot = slots.find(({ end }) => elapsed < end);
    return { track: slot.track, offset: (elapsed - slot.start) / 1000, dayPosition: elapsed / 1000 };
  };
}





const demo = [
  { title: 'Nacht', duration: 8 * 3600, tones: [220, 277, 330, 277] },
  { title: 'Overdag', duration: 8 * 3600, tones: [262, 330, 392, 330] },
  { title: 'Avond', duration: 8 * 3600, tones: [196, 247, 294, 247] },
];

const title = document.querySelector('#track');
const time = document.querySelector('#position');
const button = document.querySelector('#toggle');
const status = document.querySelector('#status');
const mode = document.querySelector('#mode');
const audio = document.querySelector('#audio');
const samples = new Map();
let playing = false;
let activeTrack;
let getPosition;

function testTone(track) {
  if (samples.has(track)) return samples.get(track);

  const rate = 8000;
  const pcmLength = rate * track.tones.length * 2;
  const wave = new DataView(new ArrayBuffer(44 + pcmLength));
  for (const [offset, label] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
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
      const gain = Math.max(0, Math.min(progress * 30, (0.65 - progress) * 10, 1));
      const sample = 1400 * gain * Math.sin(2 * Math.PI * pitch * progress);
      wave.setInt16(44 + (second * rate + frame) * 2, sample, true);
    }
  }
  const url = URL.createObjectURL(new Blob([wave.buffer], { type: 'audio/wav' }));
  samples.set(track, url);
  return url;
}

function stop(message) {
  playing = false;
  audio.pause();
  button.textContent = 'Afspelen';
  button.setAttribute('aria-pressed', 'false');
  status.textContent = message;
}

async function start(track) {
  try {
    await audio.play();
    if (playing && activeTrack === track) status.textContent = 'Speelt op de actuele plek';
  } catch (error) {
    if (playing && activeTrack === track && error.name !== 'AbortError') {
      stop('Het audiobestand kon niet worden afgespeeld. Probeer het opnieuw.');
    }
  }
}

function readMediaDuration(url) {
  return new Promise((resolve, reject) => {
    const probe = document.createElement('audio');
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => resolve(probe.duration);
    probe.onerror = () => reject(new Error(`Cannot read audio duration for ${url}.`));
    probe.src = url;
  });
}

async function loadPlaylist() {
  const playlistUrl = new URL('./playlist.m3u', location.href);
  const response = await fetch(playlistUrl, { cache: 'no-cache' });
  if (response.status === 404) {
    mode.textContent = 'Technische proef met testtonen · nog geen muziekprogrammering';
    return { tracks: demo, getPosition: createSchedule(demo) };
  }
  if (!response.ok) throw new Error('The M3U playlist could not be loaded.');
  const entries = parseM3u(await response.arrayBuffer());
  const tracks = [];
  for (const entry of entries) {
    if (/^[a-z]:[\\/]/i.test(entry.pathname) || /^file:/i.test(entry.pathname)) {
      throw new Error('Use paths relative to playlist.m3u or HTTP(S) audio URLs.');
    }
    const url = new URL(entry.pathname, playlistUrl).href;
    tracks.push({
      title: entry.title || decodeURIComponent(new URL(url).pathname.split('/').at(-1)),
      url,
      duration: await readMediaDuration(url),
    });
  }
  mode.textContent = `M3U-dagplaylist · ${tracks.length} tracks`;
  return { tracks, getPosition: createSchedule(tracks) };
}

async function initializePlayer() {
  const loaded = await loadPlaylist();
  getPosition = loaded.getPosition;

  function sync(force = false) {
    const { track, offset, dayPosition } = getPosition(new Date());
    title.textContent = track.title;
    if (track.trackId) title.dataset.trackId = track.trackId;
    else delete title.dataset.trackId;
    const clock = new Date(Math.floor(dayPosition) * 1000).toISOString().slice(11, 19);
    time.textContent = `${clock} · Amsterdam`;
    button.disabled = Boolean(track.revoked) && !playing;
    if (track.revoked) {
      if (activeTrack) {
        audio.pause();
        audio.removeAttribute('src');
        activeTrack = undefined;
      }
      status.textContent = 'Ingetrokken · overgeslagen';
      return;
    }
    if (!playing) {
      status.textContent = 'Gepauzeerd';
      return;
    }

    const changed = activeTrack !== track;
    if (changed) {
      activeTrack = track;
      audio.loop = Boolean(track.tones);
      audio.src = track.url ?? testTone(track);
    }

    const target = track.tones ? offset % track.tones.length : offset;
    const difference = Math.abs(audio.currentTime - target);
    const drift = track.tones ? Math.min(difference, Math.abs(track.tones.length - difference)) : difference;
    if (force || changed || (audio.readyState > 0 && !audio.seeking && drift > 0.4)) {
      audio.currentTime = target;
    }
    if (force || changed) void start(track);
  }

  button.addEventListener('click', () => {
    if (playing) {
      stop('Gepauzeerd');
      return;
    }
    playing = true;
    button.textContent = 'Pauzeren';
    button.setAttribute('aria-pressed', 'true');
    status.textContent = 'Bezig met afspelen…';
    sync(true);
  });
  audio.addEventListener('loadedmetadata', () => sync());
  document.addEventListener('visibilitychange', () => sync());
  setInterval(sync, 200);
  sync();
}

initializePlayer().catch(error => {
  status.textContent = error.message;
});
