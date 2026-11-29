import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.119.2';

const $ = (id) => document.getElementById(id);
const MAX_AVATAR_BYTES = 24_000_000;
const config = window.CONVOXY_CONFIG || {};
const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(config.SUPABASE_URL || '') &&
  typeof config.SUPABASE_PUBLISHABLE_KEY === 'string' &&
  config.SUPABASE_PUBLISHABLE_KEY.length > 20 &&
  !config.SUPABASE_PUBLISHABLE_KEY.includes('YOUR_');

let supabase = null;
let authMode = 'login';
let currentUser = null;
let currentProfile = null;
let friends = [];
let requests = [];
let outgoingRequests = [];
let activeFriend = null;
let liveChannel = null;
let heartbeatTimer = null;
let toastTimer = null;
let activeCall = null;
let pendingIncoming = null;
let peerConnection = null;
let localAudioStream = null;
let pendingIce = [];
const seenSignals = new Set();
const callChannels = new Map();
const earlyIceByCallId = new Map();
const unreadByFriend = new Set();

const iceServers = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' }
];

function showToast(message, duration = 3000) {
  const node = $('toast');
  node.textContent = message;
  node.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('visible'), duration);
}

function showFormMessage(id, message, kind = 'error') {
  const node = $(id);
  node.textContent = message;
  node.className = `form-message ${kind}`;
  node.classList.remove('hidden');
}
function clearFormMessage(id) {
  const node = $(id);
  node.textContent = '';
  node.classList.add('hidden');
}
function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy) {
    button.dataset.originalHtml = button.innerHTML;
    button.textContent = label || 'Please wait…';
  } else if (button.dataset.originalHtml) {
    button.innerHTML = button.dataset.originalHtml;
    delete button.dataset.originalHtml;
  }
}
function normaliseUsername(value) {
  return String(value || '').trim().toLowerCase();
}
function validUsername(value) {
  return /^[a-z0-9_]{3,24}$/.test(value);
}
function authEmailForUsername(username) {
  // Supabase Auth is email/password based. This reserved, non-deliverable address
  // lets the visible product use username/password without collecting an email.
  return `${username}@login.convoxy.invalid`;
}
function friendlyError(error) {
  const message = String(error?.message || error || 'Something went wrong.');
  if (/duplicate key|unique constraint|profiles_username_key/i.test(message)) return 'That username is already taken. Try another one.';
  if (/invalid login credentials/i.test(message)) return 'Username or password is incorrect.';
  if (/email not confirmed/i.test(message)) return 'This account still needs email confirmation. Turn off Confirm email in Supabase Auth settings for username-only sign-in.';
  if (/failed to fetch|network/i.test(message)) return 'Could not reach Supabase. Check your internet connection and the values in config.js.';
  if (/row-level security|permission denied/i.test(message)) return 'Supabase blocked this action. Check that supabase-schema.sql has been run in your project.';
  return message;
}

function setAuthMode(mode) {
  authMode = mode;
  const registering = mode === 'register';
  $('loginTab').classList.toggle('active', !registering);
  $('registerTab').classList.toggle('active', registering);
  $('loginTab').setAttribute('aria-selected', String(!registering));
  $('registerTab').setAttribute('aria-selected', String(registering));
  $('authTitle').textContent = registering ? 'Make it your space' : 'Welcome back';
  $('authSubtitle').textContent = registering ? 'Create your CONVOXY account and find your people.' : 'Sign in and pick up where you left off.';
  $('authSubmit').querySelector('span').textContent = registering ? 'Create account' : 'Log in';
  $('authPassword').setAttribute('autocomplete', registering ? 'new-password' : 'current-password');
  $('confirmPasswordRow').classList.toggle('hidden', !registering);
  $('authPasswordConfirm').required = registering;
  clearFormMessage('authError');
  clearFormMessage('authInfo');
}

function showAuth() {
  currentUser = null;
  currentProfile = null;
  friends = [];
  requests = [];
  outgoingRequests = [];
  activeFriend = null;
  $('appView').classList.add('hidden');
  $('authView').classList.remove('hidden');
  $('authForm').reset();
  setAuthMode('login');
  setConnectionStatus('offline', 'Signed out');
}

function setConnectionStatus(state, label) {
  const node = $('connectionStatus');
  node.className = `connection-status ${state}`;
  const i = document.createElement('i');
  node.replaceChildren(i, document.createTextNode(label));
}

function createAvatar(profile, className = '') {
  const avatar = document.createElement('div');
  avatar.className = `avatar ${className}`.trim();
  const username = profile?.username || '?';
  avatar.textContent = username.slice(0, 1).toUpperCase();
  if (profile?.avatar_url) {
    const image = document.createElement('img');
    image.alt = `${username}'s profile picture`;
    image.loading = 'lazy';
    image.src = profile.avatar_url;
    image.onerror = () => image.remove();
    avatar.replaceChildren(image);
  }
  return avatar;
}

function isOnline(profile) {
  if (!profile?.last_seen_at) return false;
  return Date.now() - new Date(profile.last_seen_at).getTime() < 130000;
}

function updateAvatarNode(id, profile, sizeClass = '') {
  const node = $(id);
  if (!node) return;
  node.className = `avatar ${sizeClass}`.trim();
  node.textContent = (profile?.username || '?').slice(0, 1).toUpperCase();
  if (profile?.avatar_url) {
    const image = document.createElement('img');
    image.alt = `${profile.username}'s profile picture`;
    image.loading = 'lazy';
    image.src = profile.avatar_url;
    image.onerror = () => image.remove();
    node.replaceChildren(image);
  }
}

function renderUserSummary() {
  const username = currentProfile?.username || 'username';
  $('sidebarUsername').textContent = username;
  $('settingsUsername').textContent = `@${username}`;
  updateAvatarNode('sidebarAvatar', currentProfile);
  updateAvatarNode('settingsAvatar', currentProfile, 'avatar-large');
  updateAvatarNode('railAvatar', currentProfile, 'avatar-small');
}

async function startApp(user) {
  if (!user || (currentUser && currentUser.id === user.id && !$('appView').classList.contains('hidden'))) return;
  currentUser = user;
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  $('appView').classList.remove('mobile-chat-open');
  setConnectionStatus('', 'Connecting');

  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, username, avatar_url, last_seen_at, created_at')
    .eq('id', user.id)
    .single();
  if (error || !profile) {
    showToast('Your profile was not found. Run supabase-schema.sql in your project.');
    await supabase.auth.signOut();
    showAuth();
    return;
  }
  currentProfile = profile;
  renderUserSummary();
  await updateLastSeen();
  await loadFriends();
  await setupRealtime();
  clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(updateLastSeen, 60000);
  $('welcomeState').classList.remove('hidden');
  $('conversationView').classList.add('hidden');
  activeFriend = null;
}

async function updateLastSeen() {
  if (!currentUser || !supabase) return;
  const now = new Date().toISOString();
  const { error } = await supabase.from('profiles').update({ last_seen_at: now }).eq('id', currentUser.id);
  if (!error && currentProfile) currentProfile.last_seen_at = now;
}

async function loadFriends() {
  if (!currentUser) return;
  const { data: links, error } = await supabase
    .from('friendships')
    .select('id, requester_id, addressee_id, status, created_at')
    .or(`requester_id.eq.${currentUser.id},addressee_id.eq.${currentUser.id}`)
    .order('created_at', { ascending: false });
  if (error) {
    showToast(friendlyError(error));
    return;
  }

  const accepted = (links || []).filter((row) => row.status === 'accepted');
  requests = (links || []).filter((row) => row.status === 'pending' && row.addressee_id === currentUser.id);
  outgoingRequests = (links || []).filter((row) => row.status === 'pending' && row.requester_id === currentUser.id);
  const otherIds = [...new Set((links || []).map((row) => row.requester_id === currentUser.id ? row.addressee_id : row.requester_id))];
  let profileMap = new Map();
  if (otherIds.length) {
    const { data: profiles, error: profileError } = await supabase
      .from('profiles')
      .select('id, username, avatar_url, last_seen_at')
      .in('id', otherIds);
    if (profileError) showToast(friendlyError(profileError));
    profileMap = new Map((profiles || []).map((item) => [item.id, item]));
  }

  friends = accepted
    .map((row) => ({ friendship: row, profile: profileMap.get(row.requester_id === currentUser.id ? row.addressee_id : row.requester_id) }))
    .filter((item) => item.profile)
    .sort((a, b) => a.profile.username.localeCompare(b.profile.username));
  requests = requests.map((row) => ({ ...row, profile: profileMap.get(row.requester_id) })).filter((row) => row.profile);
  outgoingRequests = outgoingRequests.map((row) => ({ ...row, profile: profileMap.get(row.addressee_id) })).filter((row) => row.profile);
  renderFriends();
  renderRequests();

  if (activeFriend) {
    const updated = friends.find((item) => item.profile.id === activeFriend.id);
    if (updated) activeFriend = updated.profile;
  }
  await refreshCallChannels();
}

function renderFriends() {
  const list = $('friendList');
  list.replaceChildren();
  $('friendCount').textContent = String(friends.length);
  if (!friends.length && !outgoingRequests.length) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-empty';
    empty.textContent = 'No chats yet. Add a friend to get started.';
    list.append(empty);
  }

  for (const item of friends) {
    const profile = item.profile;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `friend-item${activeFriend?.id === profile.id ? ' selected' : ''}`;
    button.addEventListener('click', () => openConversation(profile));
    button.append(createAvatar(profile));
    const copy = document.createElement('span');
    copy.className = 'friend-copy';
    const name = document.createElement('strong');
    name.textContent = profile.username;
    const sub = document.createElement('span');
    sub.textContent = unreadByFriend.has(profile.id) ? 'New message' : 'Direct message';
    copy.append(name, sub);
    const dot = document.createElement('i');
    dot.className = `friend-presence${isOnline(profile) ? ' online' : ''}`;
    button.append(copy, dot);
    list.append(button);
  }

  for (const item of outgoingRequests) {
    const row = document.createElement('div');
    row.className = 'request-item';
    row.append(createAvatar(item.profile));
    const details = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = item.profile.username;
    const small = document.createElement('small');
    small.textContent = 'Request sent';
    details.append(strong, small);
    row.append(details);
    list.append(row);
  }
}

function renderRequests() {
  const section = $('requestsSection');
  section.classList.toggle('hidden', requests.length === 0);
  $('requestCount').textContent = String(requests.length);
  const list = $('requestList');
  list.replaceChildren();
  for (const item of requests) {
    const row = document.createElement('div');
    row.className = 'request-item';
    row.append(createAvatar(item.profile));
    const details = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = item.profile.username;
    const small = document.createElement('small');
    small.textContent = 'Wants to connect';
    details.append(strong, small);
    const accept = document.createElement('button');
    accept.className = 'accept-request';
    accept.type = 'button';
    accept.title = 'Accept friend request';
    accept.textContent = '✓';
    accept.addEventListener('click', () => acceptFriendRequest(item.id));
    row.append(details, accept);
    list.append(row);
  }
}

async function acceptFriendRequest(id) {
  const { error } = await supabase.from('friendships').update({ status: 'accepted' }).eq('id', id).eq('addressee_id', currentUser.id);
  if (error) return showToast(friendlyError(error));
  showToast('Friend request accepted.');
  await loadFriends();
}

async function addFriend(username) {
  const handle = normaliseUsername(username);
  if (!validUsername(handle)) throw new Error('Enter a username using 3–24 letters, numbers or underscores.');
  if (handle === currentProfile.username) throw new Error('You cannot add yourself.');
  const { data: profile, error: lookupError } = await supabase
    .from('profiles')
    .select('id, username')
    .eq('username', handle)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (!profile) throw new Error('We could not find that username. Check the spelling and try again.');
  if (friends.some((item) => item.profile.id === profile.id)) throw new Error('You are already friends.');
  const { error } = await supabase.from('friendships').insert({ requester_id: currentUser.id, addressee_id: profile.id });
  if (error) {
    if (/duplicate key|unique constraint/i.test(error.message)) throw new Error('A friend request or friendship already exists.');
    throw error;
  }
  await loadFriends();
  showToast(`Friend request sent to @${profile.username}.`);
}

function openConversation(profile) {
  activeFriend = profile;
  unreadByFriend.delete(profile.id);
  $('appView').classList.add('mobile-chat-open');
  $('welcomeState').classList.add('hidden');
  $('conversationView').classList.remove('hidden');
  renderFriends();

  const heading = $('chatHeading');
  heading.replaceChildren();
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'chat-back';
  back.textContent = '‹';
  back.setAttribute('aria-label', 'Back to friends');
  back.addEventListener('click', () => $('appView').classList.remove('mobile-chat-open'));
  heading.append(back, createAvatar(profile));
  const title = document.createElement('div');
  const strong = document.createElement('strong');
  strong.textContent = profile.username;
  const sub = document.createElement('span');
  sub.className = 'chat-subname';
  sub.textContent = isOnline(profile) ? 'Online now' : 'Direct message';
  title.append(strong, sub);
  heading.append(title);

  const call = document.createElement('button');
  call.className = 'call-friend-button';
  call.type = 'button';
  call.textContent = '☎';
  call.title = `Voice call ${profile.username}`;
  call.setAttribute('aria-label', `Voice call ${profile.username}`);
  call.addEventListener('click', startVoiceCall);
  heading.append(call);

  loadMessages(profile);
  $('messageInput').focus();
}

function formatMessageTime(value) {
  const date = new Date(value);
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
}

function appendMessage(message) {
  const list = $('messagesList');
  const mine = message.sender_id === currentUser.id;
  const profile = mine ? currentProfile : activeFriend;
  const row = document.createElement('article');
  row.className = `message-row${mine ? ' mine' : ''}`;
  row.dataset.messageId = message.id;
  row.append(createAvatar(profile));
  const stack = document.createElement('div');
  stack.className = 'message-stack';
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  const author = document.createElement('strong');
  author.textContent = mine ? currentProfile.username : (activeFriend?.username || 'Friend');
  const time = document.createElement('time');
  time.dateTime = message.created_at;
  time.textContent = formatMessageTime(message.created_at);
  meta.append(author, time);
  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  bubble.textContent = message.content;
  stack.append(meta, bubble);
  row.append(stack);
  list.append(row);
  list.scrollTop = list.scrollHeight;
}

async function loadMessages(profile) {
  $('messagesList').replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'empty-conversation';
  const title = document.createElement('strong');
  title.textContent = `Say hello to @${profile.username}`;
  const body = document.createElement('span');
  body.textContent = 'This is the start of your conversation.';
  empty.append(title, body);
  $('messagesList').append(empty);

  const uid = currentUser.id;
  const fid = profile.id;
  const filter = `and(sender_id.eq.${uid},receiver_id.eq.${fid}),and(sender_id.eq.${fid},receiver_id.eq.${uid})`;
  const { data, error } = await supabase
    .from('messages')
    .select('id, sender_id, receiver_id, content, created_at')
    .or(filter)
    .order('created_at', { ascending: true })
    .limit(250);
  if (error) {
    showToast(friendlyError(error));
    return;
  }
  if (activeFriend?.id !== fid) return;
  $('messagesList').replaceChildren();
  if (!data?.length) {
    $('messagesList').append(empty);
    return;
  }
  for (const message of data) appendMessage(message);
}

async function sendMessage(event) {
  event.preventDefault();
  if (!activeFriend) return;
  const input = $('messageInput');
  const content = input.value.trim();
  if (!content) return;
  if (content.length > 4000) return showToast('Messages can be up to 4,000 characters.');
  $('sendMessageButton').disabled = true;
  const { data, error } = await supabase
    .from('messages')
    .insert({ sender_id: currentUser.id, receiver_id: activeFriend.id, content })
    .select('id, sender_id, receiver_id, content, created_at')
    .single();
  $('sendMessageButton').disabled = false;
  if (error) return showToast(friendlyError(error));
  input.value = '';
  input.style.height = 'auto';
  $('messagesList').querySelector('.empty-conversation')?.remove();
  appendMessage(data);
  input.focus();
}

async function setupRealtime() {
  if (liveChannel) {
    await supabase.removeChannel(liveChannel);
    liveChannel = null;
  }
  liveChannel = supabase.channel(`convoxy-live-${currentUser.id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'friendships' }, async () => {
      await loadFriends();
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `receiver_id=eq.${currentUser.id}` }, (event) => {
      const message = event.new;
      if (activeFriend?.id === message.sender_id) {
        $('messagesList').querySelector('.empty-conversation')?.remove();
        if (!$('messagesList').querySelector(`[data-message-id=\"${CSS.escape(message.id)}\"]`)) appendMessage(message);
      } else {
        unreadByFriend.add(message.sender_id);
        renderFriends();
        showToast('You received a new message.');
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' }, async (event) => {
      const changed = event.new;
      if (changed.id === currentUser.id) {
        currentProfile = { ...currentProfile, ...changed };
        renderUserSummary();
      }
      const friend = friends.find((item) => item.profile.id === changed.id);
      if (friend) {
        friend.profile = { ...friend.profile, ...changed };
        renderFriends();
        if (activeFriend?.id === changed.id) openConversation(friend.profile);
      }
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') setConnectionStatus('online', 'Connected');
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') setConnectionStatus('offline', 'Reconnecting');
    });
}

function callTopic(friendId) {
  const pair = [currentUser.id, friendId].sort();
  return `convoxy:call:${pair[0]}:${pair[1]}`;
}

function ensureCallChannel(friendId) {
  const existing = callChannels.get(friendId);
  if (existing) return existing;

  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  const entry = { channel: null, ready, connected: false };
  entry.channel = supabase.channel(callTopic(friendId), { config: { private: true } })
    .on('broadcast', { event: 'signal' }, (event) => {
      handleCallSignal(event?.payload).catch((error) => showToast(friendlyError(error)));
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        entry.connected = true;
        resolveReady(true);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        entry.connected = false;
        resolveReady(false);
      }
    });
  callChannels.set(friendId, entry);
  return entry;
}

async function refreshCallChannels() {
  if (!currentUser || !supabase) return;
  const wanted = new Set(friends.map((item) => item.profile.id));
  for (const [friendId, entry] of callChannels) {
    if (!wanted.has(friendId)) {
      callChannels.delete(friendId);
      await supabase.removeChannel(entry.channel);
    }
  }
  const entries = [...wanted].map((friendId) => ensureCallChannel(friendId));
  if (entries.length) await Promise.all(entries.map((entry) => entry.ready));
}

function showModal(id) { $(id).classList.remove('hidden'); }
function hideModal(id) { $(id).classList.add('hidden'); }

async function compressAvatar(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPG or WebP image.');
  if (typeof createImageBitmap !== 'function') throw new Error('This browser cannot process the image. Try a smaller JPG or PNG.');
  const bitmap = await createImageBitmap(file);
  let scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
  let canvas = document.createElement('canvas');
  let blob = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#17191f';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const quality = Math.max(.45, .9 - attempt * .07);
    blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    if (blob && blob.size <= MAX_AVATAR_BYTES) break;
    if (attempt >= 3) scale *= .72;
  }
  bitmap.close?.();
  if (!blob || blob.size > MAX_AVATAR_BYTES) throw new Error('That image could not be compressed below 25 MB. Choose another image.');
  return blob;
}

async function uploadAvatar(file) {
  const progress = $('avatarProgress');
  const bar = $('avatarProgressBar');
  progress.classList.remove('hidden');
  bar.style.width = '8%';
  try {
    const blob = await compressAvatar(file);
    bar.style.width = '35%';
    const path = `${currentUser.id}/avatar.webp`;
    const { error: uploadError } = await supabase.storage.from('avatars').upload(path, blob, {
      cacheControl: '3600', upsert: true, contentType: 'image/webp'
    });
    if (uploadError) throw uploadError;
    bar.style.width = '82%';
    const { data } = supabase.storage.from('avatars').getPublicUrl(path);
    const avatarUrl = `${data.publicUrl}?v=${Date.now()}`;
    const { error: profileError } = await supabase.from('profiles').update({ avatar_url: avatarUrl }).eq('id', currentUser.id);
    if (profileError) throw profileError;
    currentProfile.avatar_url = avatarUrl;
    renderUserSummary();
    bar.style.width = '100%';
    showToast(`Profile picture updated (${(blob.size / 1024 / 1024).toFixed(1)} MB).`);
  } catch (error) {
    showToast(friendlyError(error));
  } finally {
    setTimeout(() => progress.classList.add('hidden'), 900);
    $('avatarFile').value = '';
  }
}

async function testMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) return showToast('Microphone access requires HTTPS or localhost and a supported browser.');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    stream.getTracks().forEach((track) => track.stop());
    showToast('Microphone is ready.');
  } catch (error) {
    showToast(error.name === 'NotAllowedError' ? 'Microphone permission was blocked. Allow it in your browser or Windows privacy settings.' : friendlyError(error));
  }
}

function showCallBar(title, subtitle) {
  $('callStatusTitle').textContent = title;
  $('callStatusSubtitle').textContent = subtitle;
  $('callBar').classList.remove('hidden');
}
function hideCallBar() { $('callBar').classList.add('hidden'); }

async function createPeer(peerId, callId) {
  if (peerConnection) peerConnection.close();
  peerConnection = new RTCPeerConnection({ iceServers });
  peerConnection.onicecandidate = (event) => {
    if (event.candidate) sendCallSignal(peerId, callId, 'ice', { candidate: event.candidate.toJSON() }).catch((error) => showToast(friendlyError(error)));
  };
  peerConnection.ontrack = (event) => {
    const stream = event.streams?.[0];
    if (stream) {
      $('remoteAudio').srcObject = stream;
      $('remoteAudio').play().catch(() => showToast('Tap the page once to enable call audio.'));
    }
  };
  peerConnection.onconnectionstatechange = () => {
    if (!activeCall || activeCall.callId !== callId) return;
    if (peerConnection.connectionState === 'connected') showCallBar(`In a call with @${activeCall.peerUsername}`, 'Voice connected');
    if (peerConnection.connectionState === 'failed') showCallBar('Connection failed', 'This network may require a TURN relay.');
    if (peerConnection.connectionState === 'disconnected') showCallBar('Reconnecting…', 'Trying to restore the voice connection');
  };
  if (localAudioStream) {
    localAudioStream.getTracks().forEach((track) => peerConnection.addTrack(track, localAudioStream));
  }
  return peerConnection;
}

async function sendCallSignal(receiverId, callId, kind, payload = {}) {
  const entry = callChannels.get(receiverId) || ensureCallChannel(receiverId);
  const connected = await entry.ready;
  if (!connected || !entry.connected) throw new Error('The private voice channel is not connected. Check Realtime settings and friend status.');
  const status = await entry.channel.send({
    type: 'broadcast',
    event: 'signal',
    payload: { call_id: callId, sender_id: currentUser.id, receiver_id: receiverId, kind, payload }
  });
  if (status !== 'ok') throw new Error(`Voice signal was not delivered (${status}).`);
}

async function startVoiceCall() {
  if (!activeFriend) return;
  if (activeCall || pendingIncoming) return showToast('Finish the current call first.');
  if (!navigator.mediaDevices?.getUserMedia) return showToast('Voice calls need HTTPS or localhost and microphone support.');
  const friend = activeFriend;
  try {
    // Request microphone immediately from the user's click gesture.
    localAudioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const callId = crypto.randomUUID();
    activeCall = { callId, peerId: friend.id, peerUsername: friend.username, direction: 'outgoing' };
    pendingIce = [];
    showCallBar(`Calling @${friend.username}`, 'Waiting for them to answer…');
    const pc = await createPeer(friend.id, callId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await sendCallSignal(friend.id, callId, 'offer', { sdp: pc.localDescription.toJSON() });
  } catch (error) {
    await endVoiceCall(false);
    showToast(error.name === 'NotAllowedError' ? 'Allow microphone access to make voice calls.' : friendlyError(error));
  }
}

async function handleCallSignal(signal) {
  if (!signal || signal.sender_id === currentUser?.id) return;
  if (!signal.call_id || !signal.sender_id || !signal.kind || signal.receiver_id !== currentUser?.id) return;
  if (signal.kind !== 'ice') {
    const key = `${signal.call_id}:${signal.sender_id}:${signal.kind}`;
    if (seenSignals.has(key)) return;
    seenSignals.add(key);
  }
  const peer = friends.find((item) => item.profile.id === signal.sender_id)?.profile;
  if (signal.kind === 'offer') {
    if (activeCall || pendingIncoming) {
      await sendCallSignal(signal.sender_id, signal.call_id, 'reject', {});
      return;
    }
    pendingIncoming = { callId: signal.call_id, peerId: signal.sender_id, peerUsername: peer?.username || 'Friend', sdp: signal.payload?.sdp };
    pendingIce = earlyIceByCallId.get(signal.call_id) || [];
    earlyIceByCallId.delete(signal.call_id);
    $('incomingCallTitle').textContent = `@${pendingIncoming.peerUsername} is calling`;
    $('incomingCallText').textContent = 'Incoming voice call';
    updateAvatarNode('incomingAvatar', peer || { username: pendingIncoming.peerUsername }, 'avatar-large');
    showModal('incomingCallModal');
    return;
  }

  if (activeCall && signal.call_id === activeCall.callId) {
    if (signal.kind === 'answer' && peerConnection) {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(signal.payload.sdp));
      await flushPendingIce();
      showCallBar(`Calling @${activeCall.peerUsername}`, 'Connecting voice…');
    } else if (signal.kind === 'ice') {
      const candidate = signal.payload?.candidate;
      if (candidate) {
        if (peerConnection?.remoteDescription) await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        else pendingIce.push(candidate);
      }
    } else if (signal.kind === 'reject') {
      showToast(`@${activeCall.peerUsername} declined the call.`);
      await endVoiceCall(false);
    } else if (signal.kind === 'hangup') {
      showToast(`@${activeCall.peerUsername} ended the call.`);
      await endVoiceCall(false);
    }
    return;
  }

  if (signal.kind === 'ice') {
    const candidate = signal.payload?.candidate;
    if (candidate && pendingIncoming && signal.call_id === pendingIncoming.callId) {
      if (peerConnection?.remoteDescription) await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      else pendingIce.push(candidate);
    } else if (candidate && !activeCall) {
      const early = earlyIceByCallId.get(signal.call_id) || [];
      early.push(candidate);
      earlyIceByCallId.set(signal.call_id, early);
    }
  }
  if (pendingIncoming && signal.call_id === pendingIncoming.callId && signal.kind === 'hangup') {
    hideModal('incomingCallModal');
    pendingIncoming = null;
    showToast('The caller ended the call.');
  }
}

async function flushPendingIce() {
  if (!peerConnection?.remoteDescription || !pendingIce.length) return;
  const items = [...pendingIce];
  pendingIce = [];
  for (const candidate of items) {
    try { await peerConnection.addIceCandidate(new RTCIceCandidate(candidate)); } catch (error) { console.warn('ICE candidate could not be added', error); }
  }
}

async function acceptIncomingCall() {
  if (!pendingIncoming) return;
  const incoming = pendingIncoming;
  hideModal('incomingCallModal');
  try {
    localAudioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    activeCall = { callId: incoming.callId, peerId: incoming.peerId, peerUsername: incoming.peerUsername, direction: 'incoming' };
    pendingIncoming = null;
    const pc = await createPeer(incoming.peerId, incoming.callId);
    await pc.setRemoteDescription(new RTCSessionDescription(incoming.sdp));
    await flushPendingIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await sendCallSignal(incoming.peerId, incoming.callId, 'answer', { sdp: pc.localDescription.toJSON() });
    showCallBar(`In a call with @${incoming.peerUsername}`, 'Connecting voice…');
  } catch (error) {
    await endVoiceCall(false);
    showToast(error.name === 'NotAllowedError' ? 'Allow microphone access to answer the call.' : friendlyError(error));
  }
}

async function declineIncomingCall() {
  if (!pendingIncoming) return;
  const incoming = pendingIncoming;
  pendingIncoming = null;
  hideModal('incomingCallModal');
  try { await sendCallSignal(incoming.peerId, incoming.callId, 'reject', {}); } catch (error) { showToast(friendlyError(error)); }
}

async function endVoiceCall(notifyPeer = true) {
  const previous = activeCall;
  activeCall = null;
  if (notifyPeer && previous) {
    try { await sendCallSignal(previous.peerId, previous.callId, 'hangup', {}); } catch (error) { console.warn('Could not send hangup signal', error); }
  }
  if (peerConnection) {
    peerConnection.onicecandidate = null;
    peerConnection.ontrack = null;
    peerConnection.close();
    peerConnection = null;
  }
  if (localAudioStream) {
    localAudioStream.getTracks().forEach((track) => track.stop());
    localAudioStream = null;
  }
  $('remoteAudio').srcObject = null;
  pendingIce = [];
  hideCallBar();
}

async function cleanSession() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  await endVoiceCall(false);
  if (liveChannel && supabase) {
    await supabase.removeChannel(liveChannel);
    liveChannel = null;
  }
  if (supabase) {
    const channels = [...callChannels.values()].map((entry) => entry.channel);
    callChannels.clear();
    if (channels.length) await Promise.all(channels.map((channel) => supabase.removeChannel(channel)));
  }
  hideModal('incomingCallModal');
  pendingIncoming = null;
}

// Auth and page wiring
$('loginTab').addEventListener('click', () => setAuthMode('login'));
$('registerTab').addEventListener('click', () => setAuthMode('register'));
$('togglePassword').addEventListener('click', () => {
  const input = $('authPassword');
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  $('togglePassword').textContent = reveal ? 'Hide' : 'Show';
});
$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFormMessage('authError');
  clearFormMessage('authInfo');
  const username = normaliseUsername($('authUsername').value);
  const password = $('authPassword').value;
  if (!validUsername(username)) return showFormMessage('authError', 'Username must be 3–24 characters and use letters, numbers or underscores.');
  if (password.length < 8) return showFormMessage('authError', 'Use a password with at least 8 characters.');
  if (authMode === 'register' && password !== $('authPasswordConfirm').value) return showFormMessage('authError', 'Your passwords do not match.');
  if (!supabase) return showFormMessage('authError', 'Add your Supabase URL and publishable key to config.js first.');
  const button = $('authSubmit');
  setBusy(button, true, authMode === 'register' ? 'Creating account…' : 'Signing in…');
  try {
    if (authMode === 'register') {
      const { data, error } = await supabase.auth.signUp({
        email: authEmailForUsername(username),
        password,
        options: { data: { username } }
      });
      if (error) throw error;
      if (data.session && data.user) {
        await startApp(data.user);
      } else {
        showFormMessage('authInfo', 'Account created. For username-only login, turn off Email confirmations in Supabase → Authentication → Providers → Email, then log in.', 'info');
      }
    } else {
      const { data, error } = await supabase.auth.signInWithPassword({ email: authEmailForUsername(username), password });
      if (error) throw error;
      await startApp(data.user);
    }
  } catch (error) {
    showFormMessage('authError', friendlyError(error));
  } finally {
    setBusy(button, false);
  }
});

$('addFriendButton').addEventListener('click', () => { $('friendUsername').value = ''; clearFormMessage('friendError'); showModal('addFriendModal'); $('friendUsername').focus(); });
$('railAddFriend').addEventListener('click', () => $('addFriendButton').click());
$('welcomeAddFriend').addEventListener('click', () => $('addFriendButton').click());
$('addFriendForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFormMessage('friendError');
  const button = $('sendFriendRequest');
  setBusy(button, true, 'Sending…');
  try {
    await addFriend($('friendUsername').value);
    hideModal('addFriendModal');
  } catch (error) {
    showFormMessage('friendError', friendlyError(error));
  } finally {
    setBusy(button, false);
  }
});

function openSettings() { renderUserSummary(); showModal('settingsModal'); }
$('settingsButton').addEventListener('click', openSettings);
$('railSettings').addEventListener('click', openSettings);
$('topSettings').addEventListener('click', openSettings);
$('chooseAvatarButton').addEventListener('click', () => $('avatarFile').click());
$('avatarFile').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) uploadAvatar(file);
});
$('testMicButton').addEventListener('click', testMicrophone);
$('signOutButton').addEventListener('click', async () => {
  await cleanSession();
  const { error } = await supabase.auth.signOut();
  if (error) showToast(friendlyError(error));
  hideModal('settingsModal');
  showAuth();
});
$('messageForm').addEventListener('submit', sendMessage);
$('messageInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('messageForm').requestSubmit();
  }
});
$('messageInput').addEventListener('input', () => {
  const input = $('messageInput');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 130)}px`;
});
$('composerEmoji').addEventListener('click', () => {
  const input = $('messageInput');
  const start = input.selectionStart;
  const end = input.selectionEnd;
  input.setRangeText(' 🙂 ', start, end, 'end');
  input.focus();
});
$('endCallButton').addEventListener('click', () => endVoiceCall(true));
$('acceptCallButton').addEventListener('click', acceptIncomingCall);
$('declineCallButton').addEventListener('click', declineIncomingCall);
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => hideModal(button.dataset.close)));
document.querySelectorAll('.modal-backdrop').forEach((backdrop) => backdrop.addEventListener('click', (event) => {
  if (event.target === backdrop && backdrop.id !== 'incomingCallModal') backdrop.classList.add('hidden');
}));

if (!configured) {
  $('configWarning').classList.remove('hidden');
  $('authSubmit').disabled = true;
} else {
  supabase = createClient(config.SUPABASE_URL, config.SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
  });
  $('authSubmit').disabled = false;
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' && !session) {
      cleanSession().finally(showAuth);
    }
  });
  supabase.auth.getSession().then(async ({ data, error }) => {
    if (error) showToast(friendlyError(error));
    if (data?.session?.user) await startApp(data.session.user);
  }).catch((error) => showToast(friendlyError(error)));
}
