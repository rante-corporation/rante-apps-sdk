// Notes: each person's notes in the app's own storage at Rante (Rante.data, "appdata.user"), and a greeting from
// Rante Graph (Rante.graph.get('/me'), "graph:me.read"). A bundle app has no localStorage, cookies or IndexedDB.
(function () {
  'use strict';

  var APP_ID = '8d2f6a1c-4b3e-4f7a-9c1d-2e5b7a9c0f13';
  var PREFIX = 'notes/';

  var greeting = document.getElementById('greeting');
  var form = document.getElementById('add');
  var input = document.getElementById('text');
  var list = document.getElementById('notes');
  var emptyLine = document.getElementById('empty');
  var usageLine = document.getElementById('usage');
  var errorLine = document.getElementById('error');

  function showError(err) {
    errorLine.hidden = false;
    if (err && err.code === 'not_in_host') errorLine.textContent = 'Open this app from My apps in the Rante Portal.';
    else if (err && err.code === 'quota_exceeded') errorLine.textContent = 'Your notes are full. Delete some notes first.';
    else errorLine.textContent = 'Something went wrong: ' + (err && err.message ? err.message : err);
  }

  function clearError() {
    errorLine.hidden = true;
    errorLine.textContent = '';
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
  }

  /** A new key: notes/ and the time, so that list() returns the notes oldest first. */
  function newKey() {
    var random = Math.floor(Math.random() * 0x100000000).toString(36);
    return PREFIX + Date.now().toString(36) + '-' + random;
  }

  /** Every key under notes/, page by page. */
  function listKeys(cursor, keys) {
    return Rante.data.list('user', { prefix: PREFIX, cursor: cursor }).then(function (page) {
      page.items.forEach(function (entry) { keys.push(entry.key); });
      return page.cursor ? listKeys(page.cursor, keys) : keys;
    });
  }

  /** The notes of those keys, 50 at a time (the most getMany takes). */
  function readNotes(keys) {
    var chunks = [];
    for (var i = 0; i < keys.length; i += 50) chunks.push(keys.slice(i, i + 50));
    return Promise.all(chunks.map(function (chunk) { return Rante.data.getMany('user', chunk); }))
      .then(function (results) { return [].concat.apply([], results); });
  }

  function render(items) {
    list.textContent = '';
    items.forEach(function (item) {
      var li = document.createElement('li');
      var text = document.createElement('p');
      text.textContent = item.value && typeof item.value.text === 'string' ? item.value.text : '';
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Delete';
      remove.addEventListener('click', function () {
        clearError();
        // ifMatch: delete only the note as shown; if it changed meanwhile, show the current notes instead.
        Rante.data.delete('user', item.key, { ifMatch: item.etag })
          .catch(function (err) { if (err.code !== 'conflict') throw err; })
          .then(refresh)
          .catch(showError);
      });
      li.appendChild(text);
      li.appendChild(remove);
      list.appendChild(li);
    });
    emptyLine.hidden = items.length > 0;
  }

  function showUsage() {
    return Rante.data.usage().then(function (usage) {
      if (!usage.user) return;
      var kb = function (bytes) { return Math.ceil(bytes / 1024); };
      usageLine.textContent = 'Using ' + kb(usage.user.bytes) + ' KB of ' + kb(usage.user.maxBytes) + ' KB.';
    });
  }

  function refresh() {
    return listKeys(undefined, []).then(readNotes).then(render).then(showUsage);
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    clearError();
    // ifNoneMatch '*': never overwrite a note that already has this key.
    Rante.data.set('user', newKey(), { text: text, createdAt: new Date().toISOString() }, { ifNoneMatch: '*' })
      .then(function () {
        input.value = '';
        return refresh();
      })
      .catch(showError);
  });

  Rante.init({ appId: APP_ID, autoResize: true })
    .then(function (host) {
      applyTheme(host.theme);
      Rante.on('theme.changed', function (e) { applyTheme(e.theme); });
      Rante.setTitle('Notes').catch(function () {});
      form.hidden = false;
      // Rante Graph answers every status as a response; only a 2xx answer has the profile.
      Rante.graph.get('/me')
        .then(function (response) {
          var name = response.ok && response.body && typeof response.body.displayName === 'string' ? response.body.displayName : '';
          greeting.textContent = name ? 'Notes for ' + name : 'Your notes';
        })
        .catch(function () { greeting.textContent = 'Your notes'; });
      return refresh();
    })
    .catch(showError);
})();
