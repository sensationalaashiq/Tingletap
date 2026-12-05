/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-b1bafff1'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "tingletap-logo.jpg",
    "revision": "75015735d762fd383fc9995fbd404cd0"
  }, {
    "url": "registerSW.js",
    "revision": "1872c500de691dce40960bb85481de07"
  }, {
    "url": "index.html",
    "revision": "e7d93a82a6d63441491acf3a5d4c2890"
  }, {
    "url": "favicon.svg",
    "revision": "462a15d38dcf52f1778ebab019a5fdf1"
  }, {
    "url": "favicon.ico",
    "revision": "173c31d7b8bebfa51ec7d41ab6c55345"
  }, {
    "url": "favicon-32x32.png",
    "revision": "7f0f8aa95f09191755e229de4dcc52b3"
  }, {
    "url": "favicon-192x192.png",
    "revision": "cddf754473d7d4d0035e7e89c813d6ed"
  }, {
    "url": "favicon-16x16.png",
    "revision": "d67f5e45a699b20a7793add23b50a2ab"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "4fccd505e435bd66b5fc519e47603942"
  }, {
    "url": "assets/vendor-react-B0bdrCR7.js",
    "revision": null
  }, {
    "url": "assets/vendor-motion-D6VKtyzj.js",
    "revision": null
  }, {
    "url": "assets/vendor-firebase-2Zw8IZv-.js",
    "revision": null
  }, {
    "url": "assets/useMediaRecorder-CHQngyPx.js",
    "revision": null
  }, {
    "url": "assets/tinglebot-avatar-C6iNY6Dz.png",
    "revision": null
  }, {
    "url": "assets/index.esm-BhwA6Jkc.js",
    "revision": null
  }, {
    "url": "assets/index-epmWl574.js",
    "revision": null
  }, {
    "url": "assets/index-B8iHLrFR.css",
    "revision": null
  }, {
    "url": "assets/browser-8IC_raa8.js",
    "revision": null
  }, {
    "url": "assets/anime_male_3-B0GkPgZy.jpg",
    "revision": null
  }, {
    "url": "assets/anime_male_2-CIy01iX1.jpg",
    "revision": null
  }, {
    "url": "assets/anime_male_1-Drh975nN.jpg",
    "revision": null
  }, {
    "url": "assets/anime_female_3-CKE3cLlh.jpg",
    "revision": null
  }, {
    "url": "assets/anime_female_2-DkV1dtDY.jpg",
    "revision": null
  }, {
    "url": "assets/anime_female_1-ExXsEK23.jpg",
    "revision": null
  }, {
    "url": "assets/VerifyEmailPage-DXliBX0q.js",
    "revision": null
  }, {
    "url": "assets/TheatreCinema-CSy_kikR.css",
    "revision": null
  }, {
    "url": "assets/TheatreCinema-BI-Rqzwy.js",
    "revision": null
  }, {
    "url": "assets/RJWithdrawal-Bi7-28jG.js",
    "revision": null
  }, {
    "url": "assets/RJWithdrawal-BaJ14WkA.css",
    "revision": null
  }, {
    "url": "assets/RJEarningsDashboard-CqQM8SMi.js",
    "revision": null
  }, {
    "url": "assets/RJEarningsDashboard-BofiWAMk.css",
    "revision": null
  }, {
    "url": "assets/RJAudioRecorder-DSKAAfBr.js",
    "revision": null
  }, {
    "url": "assets/OwnerEmailCenter-DdbHeZGl.css",
    "revision": null
  }, {
    "url": "assets/OwnerEmailCenter-CGLN4UT1.js",
    "revision": null
  }, {
    "url": "assets/Leaderboard-w-1BpjH4.css",
    "revision": null
  }, {
    "url": "assets/Leaderboard-DiK028Gj.js",
    "revision": null
  }, {
    "url": "assets/CoinWalletPage-RrIjT-12.css",
    "revision": null
  }, {
    "url": "assets/CoinWalletPage-DdVXoTzq.js",
    "revision": null
  }, {
    "url": "assets/BuyCoinsPage-HTDHrYj_.css",
    "revision": null
  }, {
    "url": "assets/BuyCoinsPage-Fmc2NLFr.js",
    "revision": null
  }, {
    "url": "assets/BanKickMutePanel-Vn-JnYYs.js",
    "revision": null
  }, {
    "url": "assets/BanKickMutePanel-CbmrKPaz.css",
    "revision": null
  }, {
    "url": "assets/BadgeVideoRecorder-D_sO_wre.js",
    "revision": null
  }, {
    "url": "assets/BadgeLivenessChecker-Y1QaI-Bk.js",
    "revision": null
  }, {
    "url": "assets/BadgeAudioRecorder-Cnt40CLq.js",
    "revision": null
  }, {
    "url": "assets/AdminPanelPage-ujPm0SiL.css",
    "revision": null
  }, {
    "url": "assets/AdminPanelPage-CCWHj_Sq.css",
    "revision": null
  }, {
    "url": "assets/AdminPanelPage-BVH3td8c.js",
    "revision": null
  }, {
    "url": "assets/aistudio/Screenshot_2026-11-26-18-35-22-471_com.android.chrome_17ac28ba.jpg",
    "revision": null
  }, {
    "url": "assets/aistudio/Screenshot_2026-11-25-19-04-06-100_com.android.chrome_8e268486.jpg",
    "revision": null
  }, {
    "url": "assets/aistudio/Screenshot_2026-11-20-06-04-45-475_com.android.chrome_de2f639e.jpg",
    "revision": null
  }, {
    "url": "favicon.svg",
    "revision": "462a15d38dcf52f1778ebab019a5fdf1"
  }, {
    "url": "robots.txt",
    "revision": "a8efc9abd8663489dd551a7a55ccc85e"
  }, {
    "url": "tingletap-logo.jpg",
    "revision": "75015735d762fd383fc9995fbd404cd0"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("/index.html"), {
    denylist: [/^\/api\//, /^\/__\//]
  }));
  workbox.registerRoute(/^https:\/\/fonts\.googleapis\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-stylesheets",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.gstatic\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-webfonts",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 30,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/firebasestorage\.googleapis\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "firebase-storage-images",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 100,
      maxAgeSeconds: 2592000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/randomuser\.me\/.*/i, new workbox.CacheFirst({
    "cacheName": "avatar-images",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 200,
      maxAgeSeconds: 604800
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/api\.giphy\.com\/.*/i, new workbox.StaleWhileRevalidate({
    "cacheName": "giphy-api",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 50,
      maxAgeSeconds: 86400
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/pub-[a-zA-Z0-9]+\.r2\.dev\/.*/i, new workbox.CacheFirst({
    "cacheName": "r2-public-images",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 300,
      maxAgeSeconds: 604800
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
