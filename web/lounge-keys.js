/* Classic script, limited to ECMAScript 3 syntax and optional legacy DOM APIs. */
(function () {
  var focusNode = null;
  var player = null;
  var savedAt = 0;
  var hasResumed = false;
  var autoNextStarted = false;
  var roomTimer = null, roomBusy = false, roomStopped = false;
  var backInFlight = false;
  var backDown = false;
  var channelOverlayTimer = null, channelBusy = false;
  var channelSuccessSent = false, channelFailureSent = false;
  var channelRetryTimer = null;
  var channelRetryTargetId = '';
  var channelFreshRetryAttempted = false, channelStallTimer = null, channelStableTimer = null;
  var channelRetryDelay = 10000;
  var channelStartTimer = null;
  var channelStartTimeout = 30000;
  var oldSamsung = /maple|orsay|samsung.*smart-tv/i.test(navigator.userAgent || '') && !/tizen/i.test(navigator.userAgent || '');
  function bind(node, name, callback, capture) {
    if (node.addEventListener) { node.addEventListener(name, callback, !!capture); }
    else if (node.attachEvent) { node.attachEvent('on' + name, callback); }
    else { node['on' + name] = callback; }
  }
  function clearSelection() {
    if (focusNode) { focusNode.className = String(focusNode.className || '').replace(/(^|\s)remote-selected(?=\s|$)/g, ''); }
  }
  function mark(node) {
    clearSelection();
    focusNode = node;
    if (node) { node.className = String(node.className || '') + ' remote-selected'; }
  }
  function choose(node) {
    if (!node) { return; }
    mark(node);
    try { node.focus(); } catch (err) {}
    if (node.scrollIntoView) {
      try { node.scrollIntoView(false); } catch (err2) {}
    }
  }
  function visibleControls() {
    var list = [], nodes = document.getElementsByTagName('*'), i, node, tag;
    for (i = 0; i < nodes.length; i++) {
      node = nodes[i]; tag = String(node.tagName).toLowerCase();
      if (node.disabled || !node.offsetWidth || !node.offsetHeight) { continue; }
      if ((tag === 'a' && node.href) || (tag === 'input' && node.type !== 'hidden') || tag === 'select' || tag === 'textarea' || tag === 'button' || (tag === 'video' && node.play) || (tag === 'audio' && node.play)) { list[list.length] = node; }
    }
    return list;
  }
  function box(node) {
    if (node.getBoundingClientRect) {
      var r = node.getBoundingClientRect();
      return [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
    }
    var x = 0, y = 0, p = node;
    while (p) { x += p.offsetLeft || 0; y += p.offsetTop || 0; p = p.offsetParent; }
    return [x + node.offsetWidth / 2, y + node.offsetHeight / 2];
  }
  function direction(key) {
    var items = visibleControls(), start = focusNode, from, to, i, major, minor, cost, best = null, score = 1000000000, horizontal = key === 37 || key === 39, sign = key === 37 || key === 38 ? -1 : 1;
    if (!start || !start.offsetWidth) { choose(items[0]); return; }
    from = box(start);
    for (i = 0; i < items.length; i++) {
      if (items[i] === start) { continue; }
      to = box(items[i]);
      major = (to[horizontal ? 0 : 1] - from[horizontal ? 0 : 1]) * sign;
      minor = Math.abs(to[horizontal ? 1 : 0] - from[horizontal ? 1 : 0]);
      if (major <= 1) { continue; }
      cost = major + minor * 4 + minor * minor / major;
      if (cost < score) { score = cost; best = items[i]; }
    }
    if (best) { choose(best); }
  }
  function stop(event) {
    if (event.preventDefault) { event.preventDefault(); }
    event.returnValue = false;
    event.cancelBubble = true;
    if (event.stopPropagation) { event.stopPropagation(); }
    if (event.stopImmediatePropagation) { event.stopImmediatePropagation(); }
    return false;
  }
  function storePosition(force) {
    if (!player || !window.XMLHttpRequest) { return; }
    var kind = player.getAttribute('data-kind'), position = player.currentTime, now = new Date().getTime(), xhr;
    if ((kind !== 'film' && kind !== 'episode' && kind !== 'music') || typeof position !== 'number' || !isFinite(position) || position < 0 || !hasResumed) { return; }
    if (!force && now - savedAt < 30000) { return; }
    savedAt = now;
    try {
      xhr = new XMLHttpRequest();
      xhr.open('POST', '/tv/submit', true);
      xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
      xhr.send('op=position&id=' + encodeURIComponent(player.getAttribute('data-item')) + '&csrf=' + encodeURIComponent(player.getAttribute('data-token')) + '&seconds=' + encodeURIComponent(position));
    } catch (err) {}
  }
  function returnToPrevious() {
    if (backInFlight) { return; }
    var destination = document.getElementById('lounge-back'), links, i;
    if (!destination) {
      links = document.getElementsByTagName('a');
      for (i = 0; i < links.length; i++) {
        if (/(^|\s)return-target(\s|$)/.test(String(links[i].className || ''))) { destination = links[i]; break; }
      }
    }
    // At the root, consume Return rather than asking browser history to exit.
    if (!destination || !destination.href) { return; }
    backInFlight = true;
    storePosition(true);
    stopRoom();
    window.location.replace(destination.href);
  }
  function currentControl() {
    var node = document.activeElement;
    if (node && node !== document.body && node !== document.documentElement) { return node; }
    return focusNode;
  }
  function editControl(node) {
    var tag = node ? String(node.tagName).toLowerCase() : '';
    return tag === 'select' || (tag === 'input' && (node.type === 'text' || node.type === 'password')) || tag === 'textarea';
  }
  function isBack(ev) {
    var code = ev.keyCode || ev.which, name = String(ev.key || ev.keyIdentifier || '').toLowerCase(), editing = editControl(currentControl());
    return code === 10009 || code === 461 || (code === 166 && name !== 'channelup' && name !== 'channel_up' && name !== 'channel+') || (oldSamsung && code === 88 && !editing) || code === 27 || (code === 8 && !editing) || name === 'browserback' || name === 'goback' || name === 'xf86back' || name === 'back' || name === 'escape';
  }
  function handleBack(ev) {
    if (!isBack(ev)) { return true; }
    stop(ev);
    if (backDown || backInFlight) { return false; }
    backDown = true;
    var node = currentControl();
    if (editControl(node)) {
      try { node.blur(); } catch (err) {}
      var button = document.getElementById('lounge-back'), rail = document.getElementById('rail');
      if (button) { choose(button); }
      else if (rail) { choose(rail.getElementsByTagName('a')[0]); }
      else { focusNode = null; clearSelection(); }
    } else { returnToPrevious(); }
    return false;
  }
  function releaseBack(event) {
    var ev = event || window.event;
    if (isBack(ev)) { backDown = false; return stop(ev); }
    return true;
  }
  function resumeMedia() {
    if (hasResumed || !player) { return; }
    var offset = Number(player.getAttribute('data-offset'));
    if (offset > 0) { try { player.currentTime = offset; } catch (err) {} }
    hasResumed = true;
  }
  function stopRoom() {
    roomStopped = true;
    if (roomTimer !== null) { window.clearInterval(roomTimer); roomTimer = null; }
  }
  function roomTick() {
    if (roomStopped || roomBusy || !player || !window.XMLHttpRequest || !hasResumed) { return; }
    var room = player.getAttribute('data-room'), host = player.getAttribute('data-host') === 'yes', xhr, position;
    if (!room) { return; }
    position = player.currentTime;
    if (host && (typeof position !== 'number' || !isFinite(position) || position < 0)) { return; }
    roomBusy = true;
    try {
      xhr = new XMLHttpRequest();
      xhr.open(host ? 'POST' : 'GET', host ? '/tv/submit' : '/tv/room-state?id=' + encodeURIComponent(room), true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) { return; }
        roomBusy = false;
        if (roomStopped) { return; }
        if (xhr.status === 403 || xhr.status === 404) {
          stopRoom();
          var message = document.getElementById('media-message');
          if (message) { message.innerHTML = 'Watch room unavailable. Return to the room page.'; }
          return;
        }
        if (host || xhr.status !== 200) { return; }
        var state = String(xhr.responseText || '').split('|'), target = Number(state[0]), playing = state[1] === '1' && state[2] === '1';
        if (state.length !== 3 || !isFinite(target) || target < 0) { return; }
        try {
          if (Math.abs(player.currentTime - target) > 3) { player.currentTime = target; }
          if (playing && player.paused) { player.play(); }
          if (!playing && !player.paused) { player.pause(); }
        } catch (err) {}
      };
      if (host) {
        xhr.setRequestHeader('Content-Type','application/x-www-form-urlencoded');
        xhr.send('op=room-sync&csrf='+encodeURIComponent(player.getAttribute('data-token'))+'&room='+encodeURIComponent(room)+'&seconds='+encodeURIComponent(position)+'&playing='+(player.paused?'0':'1'));
      } else { xhr.send(null); }
    } catch (err) { roomBusy = false; }
  }
  function submitClass(name) {
    var forms = document.getElementsByTagName('form'), i, inputs, j, target = '', back = '';
    for (i = 0; i < forms.length; i++) {
      if ((' ' + forms[i].className + ' ').indexOf(' ' + name + ' ') >= 0) {
        if ((name === 'nextchannel' || name === 'prevchannel') && player && player.getAttribute('data-room')) { return true; }
        if ((name === 'nextchannel' || name === 'prevchannel') && player && player.getAttribute('data-kind') === 'channel' && !player.getAttribute('data-room')) {
          inputs = forms[i].getElementsByTagName('input');
          for (j = 0; j < inputs.length; j++) {
            if (inputs[j].name === 'id') { target = inputs[j].value; }
            else if (inputs[j].name === 'back') { back = inputs[j].value; }
          }
          if (target && target !== player.getAttribute('data-item')) { switchChannel(target, back); }
          return true;
        }
        storePosition(true);
        try { forms[i].submit(); return true; } catch (err) { return false; }
      }
    }
    return false;
  }
  function htmlText(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function clockTime(value) {
    var date = new Date(Number(value)), hours, minutes;
    if (!value || !isFinite(date.getTime())) { return ''; }
    hours = date.getHours(); minutes = date.getMinutes();
    return (hours < 10 ? '0' : '') + hours + ':' + (minutes < 10 ? '0' : '') + minutes;
  }
  function progressPercent(start, end, now) {
    start = Number(start); end = Number(end);
    if (!isFinite(start) || !isFinite(end) || end <= start) { return 0; }
    return Math.max(0, Math.min(100, ((now - start) / (end - start)) * 100));
  }
  function showChannelOverlay(fields) {
    var overlay = document.getElementById('channel-now-next'), name = document.getElementById('channel-overlay-name'), logo = document.getElementById('channel-overlay-logo'), nowTitle = document.getElementById('channel-overlay-now'), nowTime = document.getElementById('channel-overlay-now-time'), nextTitle = document.getElementById('channel-overlay-next'), nextTime = document.getElementById('channel-overlay-next-time'), nowProgress = document.getElementById('channel-overlay-now-progress'), nextProgress = document.getElementById('channel-overlay-next-progress'), now = new Date().getTime();
    if (!overlay) { return; }
    if (name) { name.innerHTML = htmlText(fields[1]); }
    if (logo) { if (fields[16]) { logo.src = fields[16]; logo.alt = fields[1] + ' logo'; logo.style.display = 'inline-block'; } else { logo.style.display = 'none'; } }
    if (nowTitle) { nowTitle.innerHTML = htmlText(fields[5] || 'Programme information unavailable'); }
    if (nowTime) { nowTime.innerHTML = clockTime(fields[6]); }
    if (nowProgress) { nowProgress.style.width = progressPercent(fields[6], fields[7], now) + '%'; }
    if (nextTitle) { nextTitle.innerHTML = htmlText(fields[8] || 'No upcoming programme information'); }
    if (nextTime) { nextTime.innerHTML = clockTime(fields[9]); }
    if (nextProgress) { nextProgress.style.width = progressPercent(fields[9], fields[10], now) + '%'; }
    overlay.style.display = 'block';
    if (channelOverlayTimer !== null) { window.clearTimeout(channelOverlayTimer); }
    channelOverlayTimer = window.setTimeout(function () { overlay.style.display = 'none'; channelOverlayTimer = null; }, 5000);
  }
  function initialOverlayValue(overlay, name) {
    return overlay ? overlay.getAttribute('data-initial-' + name) || '' : '';
  }
  function showInitialChannelOverlay() {
    var overlay = document.getElementById('channel-now-next'), fields = [];
    if (!overlay || !player || player.getAttribute('data-overlay-initial') !== 'yes') { return; }
    player.setAttribute('data-overlay-initial', 'no');
    fields[1] = initialOverlayValue(overlay, 'name');
    fields[5] = initialOverlayValue(overlay, 'now');
    fields[6] = initialOverlayValue(overlay, 'now-start');
    fields[7] = initialOverlayValue(overlay, 'now-end');
    fields[8] = initialOverlayValue(overlay, 'next');
    fields[9] = initialOverlayValue(overlay, 'next-start');
    fields[10] = initialOverlayValue(overlay, 'next-end');
    fields[16] = initialOverlayValue(overlay, 'logo');
    showChannelOverlay(fields);
  }
  function setChannelStep(name, id) {
    var forms = document.getElementsByTagName('form'), i, inputs, j, enabled = Number(id) > 0;
    for (i = 0; i < forms.length; i++) {
      if ((' ' + forms[i].className + ' ').indexOf(' ' + name + ' ') >= 0) {
        inputs = forms[i].getElementsByTagName('input');
        for (j = 0; j < inputs.length; j++) { if (inputs[j].name === 'id') { inputs[j].value = enabled ? id : player.getAttribute('data-item'); } }
        forms[i].style.display = enabled ? '' : 'none';
      }
    }
  }
  function setFallback(id, back, variant, tried) {
    var forms = document.getElementsByTagName('form'), i, inputs, j;
    for (i = 0; i < forms.length; i++) {
      if ((' ' + forms[i].className + ' ').indexOf(' fallbackform ') >= 0) {
        inputs = forms[i].getElementsByTagName('input');
        for (j = 0; j < inputs.length; j++) {
          if (inputs[j].name === 'id') { inputs[j].value = id; }
          else if (inputs[j].name === 'back') { inputs[j].value = back || '/tv'; }
          else if (inputs[j].name === 'variant') { inputs[j].value = variant || player.getAttribute('data-variant'); }
          else if (inputs[j].name === 'tried') { inputs[j].value = tried || player.getAttribute('data-variant'); }
        }
        forms[i].style.display = Number(variant) > 0 ? '' : 'none';
      }
    }
  }
  function fallbackDetails(form) {
    var inputs, i, result = { id: '', back: '', variant: '', tried: '' };
    if (!form || form.style.display === 'none') { return null; }
    inputs = form.getElementsByTagName('input');
    for (i = 0; i < inputs.length; i++) {
      if (inputs[i].name === 'id') { result.id = inputs[i].value; }
      else if (inputs[i].name === 'back') { result.back = inputs[i].value; }
      else if (inputs[i].name === 'variant') { result.variant = inputs[i].value; }
      else if (inputs[i].name === 'tried') { result.tried = inputs[i].value; }
    }
    return result.id && Number(result.variant) > 0 ? result : null;
  }
  function currentFallback() {
    var forms = document.getElementsByTagName('form'), i;
    for (i = 0; i < forms.length; i++) {
      if ((' ' + forms[i].className + ' ').indexOf(' fallbackform ') >= 0) { return fallbackDetails(forms[i]); }
    }
    return null;
  }
  function cancelChannelRetry() {
    if (channelRetryTimer !== null) { window.clearTimeout(channelRetryTimer); channelRetryTimer = null; }
    channelRetryTargetId = '';
  }
  function clearChannelStartTimer() {
    if (channelStartTimer !== null) { window.clearTimeout(channelStartTimer); channelStartTimer = null; }
  }
  function clearChannelStallTimer() {
    if (channelStallTimer !== null) { window.clearTimeout(channelStallTimer); channelStallTimer = null; }
  }
  function armChannelStallTimer() {
    var titleId, variantId, position;
    if (!player || player.getAttribute('data-kind') !== 'channel' || player.getAttribute('data-room') || channelStallTimer !== null || player.getAttribute('data-user-paused') === 'yes') { return; }
    titleId = player.getAttribute('data-item');
    variantId = player.getAttribute('data-variant');
    position = Number(player.currentTime) || 0;
    channelStallTimer = window.setTimeout(function () {
      channelStallTimer = null;
      if (!player || player.getAttribute('data-kind') !== 'channel' || player.getAttribute('data-room') || player.getAttribute('data-user-paused') === 'yes' || player.getAttribute('data-item') !== titleId || player.getAttribute('data-variant') !== variantId) { return; }
      if (player.paused || player.readyState < 3 || Math.abs((Number(player.currentTime) || 0) - position) < 0.25) { scheduleChannelRetry(); }
    }, 15000);
  }
  function armChannelStartTimer() {
    var titleId, variantId;
    clearChannelStartTimer();
    if (!player || player.getAttribute('data-kind') !== 'channel' || player.getAttribute('data-room') || player.getAttribute('data-user-paused') === 'yes') { return; }
    titleId = player.getAttribute('data-item');
    variantId = player.getAttribute('data-variant');
    channelStartTimer = window.setTimeout(function () {
      channelStartTimer = null;
      if (player && player.getAttribute('data-kind') === 'channel' && !player.getAttribute('data-room') && player.getAttribute('data-user-paused') !== 'yes' && player.getAttribute('data-item') === titleId && player.getAttribute('data-variant') === variantId && (player.paused || player.readyState < 3)) { scheduleChannelRetry(); }
    }, channelStartTimeout);
  }
  function scheduleChannelRetry(immediate) {
    var fallback, titleId, variantId, messageNode, back, retrySame, delay;
    if (!player || player.getAttribute('data-kind') !== 'channel' || player.getAttribute('data-room') || !window.XMLHttpRequest) { return; }
    reportTvSource('failure');
    messageNode = document.getElementById('media-message');
    if (channelRetryTimer !== null) { return; }
    titleId = player.getAttribute('data-item');
    variantId = player.getAttribute('data-variant');
    fallback = currentFallback();
    retrySame = !channelFreshRetryAttempted;
    if (retrySame) {
      channelFreshRetryAttempted = true;
      back = fallback ? fallback.back : '/tv';
    } else {
      if (!fallback || Number(fallback.variant) === Number(variantId)) {
        if (messageNode) { messageNode.innerHTML = 'The stream stopped. The fresh-link retry failed and no other connection is available.'; }
        return;
      }
      back = fallback.back;
    }
    delay = immediate ? 0 : channelRetryDelay;
    channelRetryTargetId = titleId;
    if (channelStableTimer !== null) { window.clearTimeout(channelStableTimer); channelStableTimer = null; }
    if (messageNode) { messageNode.innerHTML = retrySame ? (delay ? 'Stream interrupted. Requesting a fresh link shortly…' : 'Stream interrupted. Requesting a fresh link now…') : (delay ? 'Fresh-link retry failed. Trying another source shortly…' : 'Fresh-link retry failed. Trying another source now…'); }
    channelRetryTimer = window.setTimeout(function () {
      channelRetryTimer = null;
      channelRetryTargetId = '';
      if (!player || player.getAttribute('data-kind') !== 'channel' || player.getAttribute('data-room') || player.getAttribute('data-item') !== titleId || player.getAttribute('data-variant') !== variantId) { return; }
      fallback = currentFallback();
      if (retrySame) {
        messageNode = document.getElementById('media-message');
        if (messageNode) { messageNode.innerHTML = 'Reconnecting with a fresh provider link…'; }
        switchChannel(titleId, back, variantId, variantId, true);
        return;
      }
      if (!fallback || Number(fallback.variant) === Number(variantId)) {
        messageNode = document.getElementById('media-message');
        if (messageNode) { messageNode.innerHTML = 'The stream stopped. No other connection is available.'; }
        return;
      }
      messageNode = document.getElementById('media-message');
      if (messageNode) { messageNode.innerHTML = 'Trying the next source…'; }
      switchChannel(fallback.id, fallback.back, fallback.variant, fallback.tried, false);
    }, delay);
  }
  function setChannelLinks(detail, stream) {
    var links = document.getElementsByTagName('a'), i, classes;
    for (i = 0; i < links.length; i++) {
      classes = ' ' + String(links[i].className || '') + ' ';
      if (classes.indexOf(' channel-detail-link ') >= 0) { links[i].href = detail; }
      else if (classes.indexOf(' channel-stream-link ') >= 0) { links[i].href = stream; }
    }
  }
  function reportTvSource(result) {
    var xhr, titleId, variantId, body;
    if (!player || player.getAttribute('data-kind') !== 'channel' || player.getAttribute('data-room') || !window.XMLHttpRequest) { return; }
    if (result === 'success') { if (channelSuccessSent) { return; } channelSuccessSent = true; }
    else { if (channelFailureSent) { return; } channelFailureSent = true; }
    titleId = player.getAttribute('data-item');
    variantId = player.getAttribute('data-variant');
    if (!titleId || !variantId) { return; }
    body = 'op=tv-source-result&csrf=' + encodeURIComponent(player.getAttribute('data-token')) + '&id=' + encodeURIComponent(titleId) + '&variant=' + encodeURIComponent(variantId) + '&result=' + encodeURIComponent(result);
    try {
      xhr = new XMLHttpRequest();
      xhr.open('POST', '/tv/submit', true);
      xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
      xhr.send(body);
    } catch (err) {}
  }
  function switchChannel(target, back, variant, tried, freshRetry) {
    var xhr, message, token, body;
    if (channelBusy || !window.XMLHttpRequest || !player) { return; }
    cancelChannelRetry();
    clearChannelStartTimer();
    clearChannelStallTimer();
    if (!freshRetry) { channelFreshRetryAttempted = false; if (channelStableTimer !== null) { window.clearTimeout(channelStableTimer); channelStableTimer = null; } }
    channelBusy = true;
    token = player.getAttribute('data-token');
    body = 'op=channel-switch&csrf=' + encodeURIComponent(token) + '&id=' + encodeURIComponent(target) + '&back=' + encodeURIComponent(back || '/tv');
    if (variant) { body += '&variant=' + encodeURIComponent(variant) + '&tried=' + encodeURIComponent(tried || player.getAttribute('data-variant')); }
    if (freshRetry) { body += '&fresh=yes'; }
    try {
      xhr = new XMLHttpRequest();
      xhr.open('POST', '/tv/submit', true);
      xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
      xhr.onreadystatechange = function () {
        var raw, fields = [], i, messageNode, heading;
        if (xhr.readyState !== 4) { return; }
        channelBusy = false;
        raw = String(xhr.responseText || '').split('\n');
        for (i = 0; i < raw.length; i++) { try { fields[i] = decodeURIComponent(raw[i]); } catch (err) { fields[i] = ''; } }
        if (xhr.status !== 200 || fields.length < 17) {
          messageNode = document.getElementById('media-message');
          if (fields.length >= 4 && Number(fields[1]) > 0) {
            setFallback(target, back, fields[2], fields[3]);
            if (Number(fields[2]) > 0) {
              if (messageNode) { messageNode.innerHTML = freshRetry ? 'Fresh-link request failed. Trying another connection…' : 'The connection could not start. Trying another connection…'; }
              if (freshRetry) { channelFreshRetryAttempted = true; }
              scheduleChannelRetry(true);
            } else if (messageNode) { messageNode.innerHTML = freshRetry ? 'Fresh-link request failed. No other connection is available.' : 'This connection failed. No more sources are available for this channel.'; }
          } else if (messageNode) { messageNode.innerHTML = htmlText(fields[0] || 'Could not change channel.'); }
          return;
        }
        channelSuccessSent = false;
        channelFailureSent = false;
        if (!freshRetry) { channelFreshRetryAttempted = false; }
        try {
          player.setAttribute('data-overlay-initial', 'no');
          player.src = fields[2];
          player.setAttribute('data-item', fields[0]);
          player.setAttribute('data-variant', fields[13]);
          player.setAttribute('data-offset', '0');
          player.removeAttribute('data-autonext');
          player.load();
          if (player.play) { player.play(); }
        } catch (err2) {}
        armChannelStartTimer();
        heading = document.getElementById('stage');
        if (heading) {
          var title = heading.getElementsByTagName('h1');
          if (title.length) { title[0].innerHTML = htmlText(fields[1]); }
        }
        document.title = fields[1] + ' | Hearthwave';
        message = document.getElementById('media-message');
        if (message) { message.innerHTML = htmlText(fields[11] + ' / ' + fields[12] + ' · Native television playback'); }
        setChannelStep('prevchannel', fields[3]);
        setChannelStep('nextchannel', fields[4]);
        setFallback(fields[0], back, fields[14], fields[13]);
        setChannelLinks(fields[15], fields[2]);
        showChannelOverlay(fields);
      };
      xhr.send(body);
    } catch (err3) { channelBusy = false; }
  }
  function submitFallback(event, form) {
    var ev = event || window.event, fallback;
    if (!player || player.getAttribute('data-kind') !== 'channel' || player.getAttribute('data-room') || !window.XMLHttpRequest) { return true; }
    fallback = fallbackDetails(form);
    if (!fallback) { return true; }
    stop(ev);
    switchChannel(fallback.id, fallback.back, fallback.variant, fallback.tried);
    return false;
  }
  function toggleMedia() {
    if (!player || !player.play || (player.getAttribute('data-room') && player.getAttribute('data-host') !== 'yes')) { return; }
    try { if (player.paused) { player.setAttribute('data-user-paused', 'no'); player.play(); } else { player.setAttribute('data-user-paused', 'yes'); player.pause(); } } catch (err) {}
  }
  function updateTvGuideClock() {
    var clock = document.getElementById('tv-guide-clock'), display = document.getElementById('tv-guide-current-time'), programmes, now, i, item, start, end, current, labels, j, left, width, marker, markerStart, markerEnd;
    if (!clock) { return; }
    now = new Date().getTime();
    if (display) { display.innerHTML = new Date(now).toLocaleTimeString(); }
    if (clock.getAttribute('data-auto-now') === 'yes' && now >= Number(clock.getAttribute('data-window-refresh')) * 1000) {
      clock.setAttribute('data-auto-now', 'reloading');
      window.location.reload();
      return;
    }
    programmes = document.getElementsByTagName('div');
    for (i = 0; i < programmes.length; i++) {
      item = programmes[i];
      if ((' ' + item.className + ' ').indexOf(' tv-guide-programme ') < 0) { continue; }
      start = Number(item.getAttribute('data-guide-start'));
      end = Number(item.getAttribute('data-guide-end'));
      left = Number(item.getAttribute('data-guide-left'));
      width = Number(item.getAttribute('data-guide-width'));
      if (isFinite(left) && isFinite(width)) { item.style.left = left + '%'; item.style.width = width + '%'; }
      current = start <= now && end > now;
      item.className = (' ' + item.className + ' ').replace(' is-current ', ' ').replace(/^\s+|\s+$/g, '');
      if (current) { item.className += ' is-current'; }
      labels = item.getElementsByTagName('span');
      for (j = 0; j < labels.length; j++) {
        if ((' ' + labels[j].className + ' ').indexOf(' guide-progress-fill ') >= 0) { labels[j].style.width = progressPercent(start, end, now) + '%'; }
      }
    }
    for (i = 0; i < programmes.length; i++) {
      item = programmes[i];
      if ((' ' + item.className + ' ').indexOf(' tv-guide-ruler ') >= 0) {
        labels = item.getElementsByTagName('span');
        for (j = 0; j < labels.length; j++) {
          left = Number(labels[j].getAttribute('data-guide-axis'));
          if (isFinite(left)) { labels[j].style.left = left + '%'; labels[j].style.marginLeft = left > 90 ? '-36px' : '0'; }
        }
        continue;
      }
      if ((' ' + item.className + ' ').indexOf(' tv-guide-timeline ') < 0) { continue; }
      markerStart = Number(item.getAttribute('data-guide-window-start'));
      markerEnd = Number(item.getAttribute('data-guide-window-end'));
      labels = item.getElementsByTagName('span');
      for (j = 0; j < labels.length; j++) {
        if ((' ' + labels[j].className + ' ').indexOf(' tv-guide-hour-marker ') >= 0) {
          left = Number(labels[j].getAttribute('data-guide-axis'));
          if (isFinite(left)) { labels[j].style.left = left + '%'; }
        }
        if ((' ' + labels[j].className + ' ').indexOf(' tv-guide-now-marker ') < 0) { continue; }
        marker = labels[j];
        if (isFinite(markerStart) && isFinite(markerEnd) && now >= markerStart && now <= markerEnd && markerEnd > markerStart) {
          marker.style.left = ((now - markerStart) / (markerEnd - markerStart) * 100) + '%';
          marker.style.display = 'block';
        } else { marker.style.display = 'none'; }
      }
    }
  }
  function fullMedia() {
    if (!player) { return; }
    showInitialChannelOverlay();
    var container = player.parentNode, fn = container && (container.requestFullscreen || container.webkitRequestFullscreen || container.mozRequestFullScreen || container.msRequestFullscreen);
    if (container && (' ' + container.className + ' ').indexOf(' tv-fullscreen-fallback ') >= 0) { setFullscreenFallback(container, false); return; }
    try { if (fn) { fn.call(container); } else if (container) { setFullscreenFallback(container, true); } } catch (err) { if (container) { setFullscreenFallback(container, true); } }
  }
  function setFullscreenFallback(container, enabled) {
    var classes = ' ' + String(container.className || '') + ' ', bodyClasses;
    if (enabled) {
      if (classes.indexOf(' tv-fullscreen-fallback ') < 0) { container.className += ' tv-fullscreen-fallback'; }
      bodyClasses = ' ' + String(document.body.className || '') + ' ';
      if (bodyClasses.indexOf(' tv-fullscreen-fallback-body ') < 0) { document.body.className += ' tv-fullscreen-fallback-body'; }
    } else {
      container.className = classes.replace(' tv-fullscreen-fallback ', ' ').replace(/^\s+|\s+$/g, '');
      bodyClasses = ' ' + String(document.body.className || '') + ' ';
      document.body.className = bodyClasses.replace(' tv-fullscreen-fallback-body ', ' ').replace(/^\s+|\s+$/g, '');
    }
  }
  function keydown(event) {
    var ev = event || window.event, code = ev.keyCode || ev.which, name = String(ev.key || ev.keyIdentifier || '').toLowerCase(), node = currentControl(), tag = node ? String(node.tagName).toLowerCase() : '', typing = tag === 'input' && (node.type === 'text' || node.type === 'password'), choosing = tag === 'select', channelUp, channelDown;
    if (tag === 'textarea') { typing = true; }
    if (isBack(ev)) {
      if (player && player.parentNode && (' ' + player.parentNode.className + ' ').indexOf(' tv-fullscreen-fallback ') >= 0) { setFullscreenFallback(player.parentNode, false); return stop(ev); }
      return handleBack(ev);
    }
    if (oldSamsung) {
      if (code === 29460) { code = 38; }
      else if (code === 29461) { code = 40; }
      else if (code === 4) { code = 37; }
      else if (code === 5) { code = 39; }
      else if (code === 29443) { code = 13; }
    }
    if (typing || choosing) { return true; }
    channelUp = code === 427 || code === 166 || code === 33 || name === 'channelup' || name === 'channel_up' || name === 'channel+' || name === 'ch+';
    channelDown = code === 428 || code === 167 || code === 34 || name === 'channeldown' || name === 'channel_down' || name === 'channel-' || name === 'ch-';
    if (player && player.getAttribute('data-kind') === 'channel' && (channelUp || channelDown)) {
      if (submitClass(channelUp ? 'nextchannel' : 'prevchannel')) { return stop(ev); }
    }
    if (code >= 37 && code <= 40) { direction(code); return stop(ev); }
    if (code === 13 && node && tag === 'a') { window.location.href = node.href; return stop(ev); }
    if (code === 13 && node && tag === 'input' && (node.type === 'submit' || node.type === 'button') && node.click) { node.click(); return stop(ev); }
    if (player && player.play && (code === 415 || code === 19 || code === 10252)) {
      if (player.getAttribute('data-room') && player.getAttribute('data-host') !== 'yes') { return stop(ev); }
      try { if (code === 19 || (code === 10252 && !player.paused)) { player.pause(); } else { player.play(); } } catch (err2) {}
      return stop(ev);
    }
    if (player && (code === 412 || code === 417)) {
      if (player.getAttribute('data-room') && player.getAttribute('data-host') !== 'yes') { return stop(ev); }
      try { player.currentTime = Math.max(0, player.currentTime + (code === 412 ? -10 : 10)); } catch (err3) {}
      return stop(ev);
    }
    return true;
  }
  function init() {
    var items = visibleControls(), i, initial = document.getElementById('account'), stage = document.getElementById('stage'), rail = document.getElementById('rail'), links;
    for (i = 0; i < items.length; i++) {
      bind(items[i], 'focus', function (event) { var ev = event || window.event; mark(ev.target || ev.srcElement); });
    }
    updateTvGuideClock();
    var guideClock = document.getElementById('tv-guide-clock');
    if (guideClock) {
      window.setInterval(updateTvGuideClock, 60000);
      if (guideClock.getAttribute('data-auto-now') === 'yes') {
        var guideDelay = Number(guideClock.getAttribute('data-window-refresh')) * 1000 - new Date().getTime() + 1000;
        if (guideDelay > 0) { window.setTimeout(function () { window.location.reload(); }, guideDelay); }
      }
    }
    player = document.getElementById('media');
    if (player && player.getAttribute('data-kind') === 'channel' && !player.getAttribute('data-room')) {
      var fallbackForms = document.getElementsByTagName('form'), formIndex;
      for (formIndex = 0; formIndex < fallbackForms.length; formIndex++) {
        if ((' ' + fallbackForms[formIndex].className + ' ').indexOf(' fallbackform ') >= 0) {
          (function (form) { bind(form, 'submit', function (event) { return submitFallback(event, form); }); }(fallbackForms[formIndex]));
        }
      }
    }
    var report = document.getElementById('stalker-debug-report');
    if(report && player) {
      var original = report.value, events = [], started = new Date().getTime();
      var snapshot = function(name) {
        if(events.length < 24 && name !== 'timeupdate') { events[events.length] = name + ' @ ' + (new Date().getTime()-started) + 'ms'; }
        report.value = original + '\nDevice: ' + navigator.userAgent + '\nPage protocol: ' + window.location.protocol + '\nEvents: ' + events.join(', ') + '\nMedia error: ' + (player.error ? player.error.code : 0) + '\nReady/network: ' + player.readyState + '/' + player.networkState + '\nDecoded size: ' + (player.videoWidth||0) + 'x' + (player.videoHeight||0) + '\nPlayback seconds: ' + Math.round(player.currentTime||0);
        if(player.canPlayType) {report.value += '\nNative HLS: ' + (player.canPlayType('application/vnd.apple.mpegurl')||'not reported') + '\nMPEG-TS: ' + (player.canPlayType('video/mp2t')||'not reported');}
      };
      var names=['loadedmetadata','canplay','playing','waiting','stalled','error','abort','timeupdate','pause'], j;
      for(j=0;j<names.length;j++){(function(name){bind(player,name,function(){snapshot(name);});}(names[j]));}
      snapshot('initial');
      window.setTimeout(function(){snapshot('15-second check');},15000);
    }
    if (player && player.play) {
      bind(player, 'loadedmetadata', resumeMedia);
      if (player.readyState > 0) { resumeMedia(); }
      if (player.getAttribute('data-room') && window.XMLHttpRequest) {
        roomTimer = window.setInterval(roomTick, 3000);
        bind(window, 'unload', stopRoom);
        if (player.getAttribute('data-host') === 'yes') { bind(player, 'play', roomTick); bind(player, 'pause', roomTick); bind(player, 'seeked', roomTick); }
      }
      bind(player, 'timeupdate', function () { storePosition(false); });
      bind(player, 'pause', function () { storePosition(true); });
      bind(player, 'play', armChannelStartTimer);
      bind(player, 'playing', function () {
        clearChannelStartTimer();
        clearChannelStallTimer();
        if (player.getAttribute('data-overlay-initial') === 'yes') { showInitialChannelOverlay(); }
        if (channelRetryTargetId === player.getAttribute('data-item')) { cancelChannelRetry(); }
        reportTvSource('success');
        if (channelFreshRetryAttempted) {
          if (channelStableTimer !== null) { window.clearTimeout(channelStableTimer); }
          channelStableTimer = window.setTimeout(function () { channelStableTimer = null; channelFreshRetryAttempted = false; }, 60000);
        }
      });
      bind(player, 'ended', function () {
        storePosition(true);
        var note = document.getElementById('media-message');
        if (!autoNextStarted && note && note.getAttribute('data-autonext') === 'yes') { autoNextStarted = true; submitClass('nextform'); }
      });
      var toggle = document.getElementById('media-toggle'), full = document.getElementById('media-full'), screen = player.parentNode;
      if (toggle) { if (player.getAttribute('data-room') && player.getAttribute('data-host') !== 'yes') { toggle.style.display = 'none'; } else { bind(toggle, 'click', toggleMedia); } }
      if (full) { if (screen) { bind(full, 'click', fullMedia); } else { full.style.display = 'none'; } }
      bind(player, 'error', function () {
        clearChannelStartTimer();
        clearChannelStallTimer();
        reportTvSource('failure');
        var message = document.getElementById('media-message');
        if (message) { message.innerHTML = 'Stream interrupted. Checking the connection and preparing recovery…'; }
        scheduleChannelRetry(true);
      });
      bind(player, 'waiting', armChannelStallTimer);
      bind(player, 'stalled', armChannelStallTimer);
      bind(player, 'pause', function () { if (player.getAttribute('data-user-paused') === 'yes') { clearChannelStartTimer(); clearChannelStallTimer(); } else { armChannelStallTimer(); } });
      armChannelStartTimer();
      if (player.getAttribute('data-overlay-initial') === 'yes' && player.readyState >= 3 && !player.paused) { showInitialChannelOverlay(); }
      if (player.getAttribute('data-kind') === 'channel' && player.readyState >= 3 && !player.paused) { reportTvSource('success'); }
      else if (player.getAttribute('data-kind') === 'channel' && player.error) { reportTvSource('failure'); }
    }
    if (player && player.play && !initial) { initial = document.getElementById('media-toggle'); }
    var anchor = String(window.location.hash || '').slice(1);
    if (/^lounge-(focus|item)-[0-9-]+$/.test(anchor)) {
      var previous = document.getElementById(anchor);
      if (previous) { initial = previous; }
    }
    if (!initial && stage) {
      links = stage.getElementsByTagName('a');
      if (links.length) { initial = links[0]; }
    }
    if (!initial && rail) {
      links = rail.getElementsByTagName('a');
      for (i = 0; i < links.length; i++) { if (String(links[i].className).indexOf('active') !== -1) { initial = links[i]; break; } }
    }
    choose(initial || items[0]);
  }
  // Capture Return before the browser's own Back/Exit handler where supported.
  var keyTarget = window.addEventListener ? window : document;
  bind(keyTarget, 'keydown', keydown, true);
  bind(keyTarget, 'keypress', function (event) { var ev = event || window.event; if (isBack(ev)) { return handleBack(ev); } return true; }, true);
  bind(keyTarget, 'keyup', releaseBack, true);
  bind(window, 'blur', function () { backDown = false; });
  bind(window, 'load', init);
}());
