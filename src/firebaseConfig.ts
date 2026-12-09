// Google sign-in finishes on a helper page at the auth domain. Safari and other
// browsers that keep each site's storage apart lose track of the sign-in when
// that page is on another site ("missing initial state"), so the site's own
// address is used when it's one Firebase Hosting serves the helper page on.
const HOSTING_DOMAINS = ["swingscore-ab034.web.app", "swingscore-ab034.firebaseapp.com"];

function getAuthDomain() {
  const host = typeof window === "undefined" ? "" : window.location.host;
  return HOSTING_DOMAINS.includes(host) ? host : "swingscore-ab034.firebaseapp.com";
}

// These values identify the project and aren't secret. Access is controlled by
// firestore.rules and the API.
export const firebaseConfig = {
  apiKey: "AIzaSyC0UJHfQ0LEITeVL21nhHQ2mCTGZB2TTng",
  authDomain: getAuthDomain(),
  projectId: "swingscore-ab034",
  storageBucket: "swingscore-ab034.firebasestorage.app",
  messagingSenderId: "183309968220",
  appId: "1:183309968220:web:15c84455007d3b59281799"
};
