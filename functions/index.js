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


exports.bootstrapUser = onCall(async (request) => {
  const uid = requireUser(request);
  const userRef = await ensureUser(uid);
  const snap = await userRef.get();
  const data = snap.data() || {};
  return {
    uid,
    displayName: cleanText(data.displayName, 40) || "MR Dubai Member",
    username: cleanText(data.username, 24),
    bio: cleanText(data.bio, 160),
    country: cleanText(data.country, 56),
    avatar: cleanText(data.avatar, 8) || "👤"
  };
});

exports.updateMyProfile = onCall(async (request) => {
  const uid = requireUser(request);
  const displayName = cleanText(request.data?.displayName, 40) || "MR Dubai Member";
  const username = cleanText(request.data?.username, 24).replace(/[^a-zA-Z0-9_]/g, "");
  const bio = cleanText(request.data?.bio, 160);
  const country = cleanText(request.data?.country, 56);
  const avatar = cleanText(request.data?.avatar, 8) || "👤";
  if (username.length > 0 && username.length < 3) {
    throw new HttpsError("invalid-argument", "Username must be at least 3 characters.");
  }
  const userRef = await ensureUser(uid);
  await userRef.set({
    displayName, username, bio, country, avatar,
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return { success: true, displayName, username, bio, country, avatar };
});

exports.createRoom = onCall(async (request) => {
  const uid = requireUser(request);
  const title = cleanText(request.data?.title, 60);
  const topic = cleanText(request.data?.topic, 120);
  if (title.length < 3) {
    throw new HttpsError("invalid-argument", "Room title must be 3–60 characters.");
  }

  await ensureUser(uid);
  const roomRef = db.collection("rooms").doc();
  await roomRef.create({
    title,
    topic,
    ownerUid: uid,
    status: "waiting",
    memberCount: 1,
    seatLimit: 8,
    isPrivate: request.data?.isPrivate === true,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  return { roomId: roomRef.id, status: "waiting" };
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

// Coin credits, purchases, VIP upgrades and withdrawals are intentionally
// not exposed as client-callable operations. They require verified payment,
// fraud controls, compliance review and server-side admin approval.
