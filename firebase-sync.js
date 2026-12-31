import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCLvUA2goX5sdqUdHaO95S_ncSgp-0jczs",
  authDomain: "pongal-festival-archive.firebaseapp.com",
  projectId: "pongal-festival-archive",
  storageBucket: "pongal-festival-archive.firebasestorage.app",
  messagingSenderId: "1044671236050",
  appId: "1:1044671236050:web:5d300c12a5b3fdb72c2a0b",
  measurementId: "G-74F4VWZE0Z"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

export function subscribeYear(year, onData) {
  const ref = doc(db, "pongal_years", String(year));
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        onData(snap.data());
      } else {
        onData({ games: [], photos: [], driveUrl: "" });
      }
    },
    (err) => {
      console.error("Firestore subscribe error:", err);
    }
  );
}

export async function saveYearToCloud(year, yearData) {
  const ref = doc(db, "pongal_years", String(year));
  await setDoc(ref, yearData, { merge: true });
}

export async function seedYearIfEmpty(year, yearData) {
  const ref = doc(db, "pongal_years", String(year));
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, yearData);
  }
}