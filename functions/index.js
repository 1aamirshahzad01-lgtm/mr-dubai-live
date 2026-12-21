const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions } = require("firebase-functions/v2");

initializeApp();
const db = getFirestore();
setGlobalOptions({ region: "asia-southeast1", maxInstances: 10 });

const GIFT_CATALOG = Object.freeze({
  rose: { name: "Rose", coins: 10, emoji: "🌹" },
  heart: { name: "Heart", coins: 50, emoji: "💖" },
  crown: { name: "Crown", coins: 200, emoji: "👑" }
});

function requireUser(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Please sign in first.");
  }
  return request.auth.uid;
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/[<>]/g, "").slice(0, maxLength);
}

async function ensureUser(uid) {
  const ref = db.collection("users").doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.create(ref, {
        uid,
        displayName: "MR Dubai Member",
        coinBalance: 0,
        vipLevel: 0,
        role: "member",
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
  });
  return ref;
}

exports.createRoom = onCall(async (request) => {
  const uid = requireUser(request);
  const title = cleanText(request.data?.title, 40);
  const topic = cleanText(request.data?.topic, 120);
  const welcomeMessage = cleanText(request.data?.welcomeMessage, 120) ||
    "Welcome! Be kind and respect everyone.";
  const seatLimit = Number(request.data?.seatLimit);
  const allowedSeatLimits = [6, 10, 12, 16, 25];

  if (title.length < 3) {
    throw new HttpsError("invalid-argument", "Room title must be 3–40 characters.");
  }
  if (!allowedSeatLimits.includes(seatLimit)) {
    throw new HttpsError("invalid-argument", "Choose 6, 10, 12, 16 or 25 seats.");
  }

  await ensureUser(uid);
  const roomRef = db.collection("rooms").doc();
  await roomRef.create({
    title,
    topic,
    welcomeMessage,
    ownerUid: uid,
    status: "waiting",
    memberCount: 1,
    seatLimit,
    isPrivate: request.data?.isPrivate === true,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  return { roomId: roomRef.id, seatLimit, status: "waiting" };
});

exports.sendGift = onCall(async (request) => {
  const uid = requireUser(request);
  const roomId = cleanText(request.data?.roomId, 100);
  const recipientUid = cleanText(request.data?.recipientUid, 128);
  const giftId = cleanText(request.data?.giftId, 30).toLowerCase();
  const gift = GIFT_CATALOG[giftId];

  if (!roomId || !recipientUid || recipientUid === uid || !gift) {
    throw new HttpsError("invalid-argument", "Gift, room or recipient is invalid.");
  }

  const roomRef = db.collection("rooms").doc(roomId);
  const senderRef = db.collection("users").doc(uid);
  const recipientRef = db.collection("users").doc(recipientUid);
  const eventRef = db.collection("giftEvents").doc();
  const ledgerRef = db.collection("walletLedger").doc();

  await db.runTransaction(async (tx) => {
    const [roomSnap, senderSnap, recipientSnap] = await Promise.all([
      tx.get(roomRef), tx.get(senderRef), tx.get(recipientRef)
    ]);
    if (!roomSnap.exists || roomSnap.data().status === "ended") {
      throw new HttpsError("not-found", "This room is not available.");
    }
    if (!senderSnap.exists || !recipientSnap.exists) {
      throw new HttpsError("failed-precondition", "Both accounts must be initialized.");
    }
    const balance = Number(senderSnap.data().coinBalance || 0);
    if (!Number.isSafeInteger(balance) || balance < gift.coins) {
      throw new HttpsError("failed-precondition", "Not enough coins.");
    }

    tx.update(senderRef, {
      coinBalance: balance - gift.coins,
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.create(ledgerRef, {
      uid,
      type: "gift_sent",
      amount: -gift.coins,
      giftId,
      roomId,
      createdAt: FieldValue.serverTimestamp()
    });
    tx.create(eventRef, {
      roomId,
      senderUid: uid,
      recipientUid,
      giftId,
      giftName: gift.name,
      emoji: gift.emoji,
      coinAmount: gift.coins,
      createdAt: FieldValue.serverTimestamp()
    });
  });

  return { success: true, gift: gift.name, coinsSpent: gift.coins };
});


exports.bootstrapUser = onCall(async (request) => {
  const uid = requireUser(request);
  const ref = await ensureUser(uid);
  const displayName = cleanText(request.data?.displayName, 30);
  if (displayName) {
    await ref.set({
      displayName,
      email: cleanText(request.auth.token.email, 254),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  }
  return { success: true };
});

exports.updateMyProfile = onCall(async (request) => {
  const uid = requireUser(request);
  const ref = await ensureUser(uid);
  const displayName = cleanText(request.data?.displayName, 30) || "MR Dubai Member";
  const username = cleanText(request.data?.username, 20).replace(/^@/, "");
  const bio = cleanText(request.data?.bio, 120);
  const country = cleanText(request.data?.country, 40);
  const allowedAvatars = ["👤", "🌟", "🎤", "🌹", "👑", "💎"];
  const avatar = allowedAvatars.includes(request.data?.avatar) ? request.data.avatar : "👤";
  await ref.set({
    displayName, username, bio, country, avatar,
    email: cleanText(request.auth.token.email, 254),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return { success: true };
});

// Coin credits, purchases, VIP upgrades and withdrawals are intentionally
// not exposed as client-callable operations. They require verified payment,
// fraud controls, compliance review and server-side admin approval.


function requireAgencyOwner(request) {
  const uid = requireUser(request);
  const agencyId = cleanText(request.auth.token.agencyId, 80);
  if (request.auth.token.agencyOwner !== true || !agencyId) {
    throw new HttpsError("permission-denied", "Only a verified agency owner can manage agency groups.");
  }
  return { uid, agencyId };
}

exports.createAgencyGroup = onCall(async (request) => {
  const { uid, agencyId } = requireAgencyOwner(request);
  const name = cleanText(request.data?.name, 40);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Group name must be 2–40 characters.");
  const ref = db.collection("agencyGroups").doc();
  await ref.create({
    name,
    agencyId,
    ownerUid: uid,
    memberUids: [uid],
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  return { groupId: ref.id };
});

exports.addAgencyGroupMember = onCall(async (request) => {
  const { uid, agencyId } = requireAgencyOwner(request);
  const groupId = cleanText(request.data?.groupId, 100);
  const memberUid = cleanText(request.data?.memberUid, 128);
  if (!groupId || !memberUid || memberUid === uid) {
    throw new HttpsError("invalid-argument", "A valid host account UID is required.");
  }
  const groupRef = db.collection("agencyGroups").doc(groupId);
  const userRef = db.collection("users").doc(memberUid);
  await db.runTransaction(async (tx) => {
    const [groupSnap, userSnap] = await Promise.all([tx.get(groupRef), tx.get(userRef)]);
    if (!groupSnap.exists || groupSnap.data().ownerUid !== uid || groupSnap.data().agencyId !== agencyId) {
      throw new HttpsError("permission-denied", "You cannot manage this agency group.");
    }
    if (!userSnap.exists || userSnap.data().agencyId !== agencyId || userSnap.data().agencyStatus !== "active") {
      throw new HttpsError("failed-precondition", "This account is not an active host in your agency.");
    }
    const members = groupSnap.data().memberUids || [];
    if (members.length >= 200) throw new HttpsError("resource-exhausted", "This group has reached its member limit.");
    tx.update(groupRef, { memberUids: FieldValue.arrayUnion(memberUid), updatedAt: FieldValue.serverTimestamp() });
  });
  return { success: true };
});

exports.sendAgencyGroupMessage = onCall(async (request) => {
  const uid = requireUser(request);
  const groupId = cleanText(request.data?.groupId, 100);
  const message = cleanText(request.data?.text, 500);
  if (!groupId || !message) throw new HttpsError("invalid-argument", "Enter a message up to 500 characters.");
  const groupRef = db.collection("agencyGroups").doc(groupId);
  const userRef = db.collection("users").doc(uid);
  const [groupSnap, userSnap] = await Promise.all([groupRef.get(), userRef.get()]);
  if (!groupSnap.exists || !(groupSnap.data().memberUids || []).includes(uid)) {
    throw new HttpsError("permission-denied", "You are not a member of this group.");
  }
  const senderName = cleanText(userSnap.exists ? userSnap.data().displayName : "", 30) || "Agency Host";
  await groupRef.collection("messages").add({
    uid,
    senderName,
    text: message,
    createdAt: FieldValue.serverTimestamp()
  });
  await groupRef.set({ updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { success: true };
});
