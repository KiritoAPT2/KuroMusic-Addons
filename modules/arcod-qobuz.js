(function () {
'use strict';

var BASE = 'https://arcod.xyz';
var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

async function json(url, timeoutMs) {
  var opts = {
    headers: {
      'Accept': 'application/json',
      'User-Agent': UA
    }
  };
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    opts.signal = AbortSignal.timeout(timeoutMs || 8000);
  }
  var response = await fetch(url, opts);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return await response.json();
}

async function readHead(response, maxBytes) {
  if (response.body && typeof response.body.getReader === 'function') {
    var reader = response.body.getReader();
    var chunks = [];
    var total = 0;
    try {
      while (total < maxBytes) {
        var step = await reader.read();
        if (step.done) break;
        var chunk = step.value;
        if (!chunk || !chunk.length) continue;
        chunks.push(chunk);
        total += chunk.length;
      }
    } finally {
      try { await reader.cancel(); } catch (_) {}
    }
    var bytes = new Uint8Array(Math.min(total, maxBytes));
    var offset = 0;
    for (var i = 0; i < chunks.length && offset < bytes.length; i++) {
      var part = chunks[i];
      var take = Math.min(part.length, bytes.length - offset);
      bytes.set(part.subarray(0, take), offset);
      offset += take;
    }
    return bytes;
  }
  var buffer = await response.arrayBuffer();
  var all = new Uint8Array(buffer);
  return all.subarray(0, Math.min(all.length, maxBytes));
}

function readFlacInfo(bytes) {
  if (!bytes || bytes.length < 42) return null;
  if (bytes[0] !== 0x66 || bytes[1] !== 0x4C || bytes[2] !== 0x61 || bytes[3] !== 0x43) return null;
  if ((bytes[4] & 0x7F) !== 0) return null;
  var blockLength = (bytes[5] << 16) | (bytes[6] << 8) | bytes[7];
  if (blockLength < 34) return null;
  var sampleRate = (bytes[18] << 12) | (bytes[19] << 4) | (bytes[20] >> 4);
  var channels = ((bytes[20] >> 1) & 0x07) + 1;
  var bitDepth = (((bytes[20] & 0x01) << 4) | (bytes[21] >> 4)) + 1;
  var totalHigh = bytes[21] & 0x0F;
  var totalLow = ((bytes[22] << 24) | (bytes[23] << 16) | (bytes[24] << 8) | bytes[25]) >>> 0;
  var totalSamples = totalHigh * 4294967296 + totalLow;
  if (!sampleRate || !bitDepth) return null;
  return {
    sampleRate: sampleRate,
    bitDepth: bitDepth,
    channels: channels,
    totalSamples: totalSamples
  };
}

async function probeFlac(url, timeoutMs) {
  var opts = {
    headers: {
      'Accept': 'audio/flac,audio/*;q=0.9,*/*;q=0.8',
      'Range': 'bytes=0-255',
      'User-Agent': UA
    }
  };
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    opts.signal = AbortSignal.timeout(timeoutMs || 8000);
  }
  var response = await fetch(url, opts);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  var contentType = '';
  if (response.headers && typeof response.headers.get === 'function') {
    contentType = String(response.headers.get('content-type') || '');
  }
  var lowerType = contentType.toLowerCase();
  if (lowerType.indexOf('mpeg') >= 0 || lowerType.indexOf('mp3') >= 0) {
    return { isMp3: true, mimeType: contentType };
  }
  var bytes = await readHead(response, 256);
  var info = readFlacInfo(bytes);
  if (!info) throw new Error('Not FLAC');
  return { isMp3: false, mimeType: 'audio/flac', info: info };
}

function mapTrack(item) {
  var rawId = item && item.id != null ? String(item.id) : '';
  var title = item && item.title ? String(item.title) : '';
  if (!rawId || !title) return null;
  if (item.streamable === false) return null;

  var artist = (item.performer && item.performer.name) ? String(item.performer.name) : '';
  var album = (item.album && item.album.title) ? String(item.album.title) : '';
  var artwork = (item.album && item.album.image && item.album.image.large) ? String(item.album.image.large) : null;
  var duration = Math.max(0, Math.round(Number(item.duration) || 0));
  var hires = item.hires === true || Number(item.maximum_bit_depth) > 16;

  return {
    id: 'ar_' + encodeURIComponent(rawId),
    title: title,
    artist: artist,
    album: album,
    albumCover: artwork,
    duration: duration,
    audioQuality: hires ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
    format: 'flac'
  };
}

async function searchTracks(text, limit, context) {
  var q = String(text || '').trim();
  if (!q) return { tracks: [], total: 0 };
  var searchLimit = Math.max(1, Math.min(25, limit || 15));

  try {
    var url = BASE + '/api/search?q=' + encodeURIComponent(q) + '&limit=' + searchLimit;
    var payload = await json(url, 6000);
    var items = (payload && payload.data && payload.data.tracks && Array.isArray(payload.data.tracks.items))
      ? payload.data.tracks.items
      : [];
    var tracks = [];
    var seen = {};
    for (var i = 0; i < items.length; i++) {
      var row = mapTrack(items[i]);
      if (!row || seen[row.id]) continue;
      seen[row.id] = true;
      tracks.push(row);
      if (tracks.length >= searchLimit) break;
    }
    return { tracks: tracks, total: tracks.length };
  } catch (_) {
    return { tracks: [], total: 0 };
  }
}

async function getTrackStreamUrl(id, quality, context) {
  try {
    var rawId = decodeURIComponent(String(id || ''));
    var trackId = rawId.replace(/^(ar_|ar::)/, '');
    if (!trackId) return null;

    var qStr = String(quality || 'LOSSLESS').toUpperCase();
    var chain = qStr.indexOf('LOW') >= 0 ? [5] : (qStr === 'HIGH' ? [7, 6] : [27, 7, 6]);

    for (var i = 0; i < chain.length; i++) {
      var qCode = chain[i];
      try {
        var ticket = await json(BASE + '/api/player/stream/' + encodeURIComponent(trackId) + '?quality=' + qCode, 7000);
        if (ticket && ticket.url && ticket.url.indexOf('https://') === 0) {
          var isMp3 = qCode === 5 || (ticket.mimeType && ticket.mimeType.indexOf('mpeg') >= 0);
          if (isMp3) {
            return {
              streamUrl: ticket.url,
              track: {
                id: String(id),
                audioQuality: 'HIGH',
                mimeType: ticket.mimeType || 'audio/mpeg',
                bitDepth: 16,
                sampleRate: 44100,
                audioModes: ['STEREO']
              }
            };
          }
          var probe = await probeFlac(ticket.url, 7000);
          if (probe.isMp3) {
            return {
              streamUrl: ticket.url,
              track: {
                id: String(id),
                audioQuality: 'HIGH',
                mimeType: probe.mimeType || 'audio/mpeg',
                bitDepth: 16,
                sampleRate: 44100,
                audioModes: ['STEREO']
              }
            };
          }
          var actualHiRes = probe.info.bitDepth > 16 || probe.info.sampleRate > 48000;
          return {
            streamUrl: ticket.url,
            track: {
              id: String(id),
              audioQuality: actualHiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
              mimeType: 'audio/flac',
              bitDepth: probe.info.bitDepth,
              sampleRate: probe.info.sampleRate,
              audioModes: ['STEREO']
            }
          };
        }
      } catch (_) {}
    }
    return null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  searchTracks: searchTracks,
  getTrackStreamUrl: getTrackStreamUrl
};

})();

