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
  if (!response.ok) {
    var error = new Error('HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  return await response.json();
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
          var isHiRes = qCode === 27 || Number(ticket.quality) === 27;
          return {
            streamUrl: ticket.url,
            track: {
              id: String(id),
              audioQuality: isHiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
              mimeType: ticket.mimeType || 'audio/flac',
              bitDepth: isHiRes ? 24 : 16,
              sampleRate: isHiRes ? 96000 : 44100,
              audioModes: ['STEREO']
            }
          };
        }
      } catch (error) {
        if (error && error.status === 429) return null;
      }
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

