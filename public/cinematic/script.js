(() => {
  const page = document.querySelector(".cs-page");
  const videoStage = document.querySelector(".cs-video-stage");
  const video = document.querySelector(".cs-background-video");
  const progressBar = document.querySelector(".cs-progress__bar");
  const nav = document.querySelector("[data-nav]");
  const toggle = document.querySelector("[data-menu-toggle]");
  const mobileMenu = document.querySelector("[data-mobile-menu]");
  const revealItems = Array.from(document.querySelectorAll(".cs-reveal"));
  const previewVideos = Array.from(document.querySelectorAll(".cs-item-media video, .cs-work-media video"));
  const snapSections = Array.from(document.querySelectorAll(".cs-snap"));
  const visiblePreviewVideos = new Set();
  const debugEnabled = new URLSearchParams(window.location.search).has("debug");

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  let debugPanel = null;

  let duration = 0;
  let targetTime = 0;
  let lastWrittenTime = -1;
  let lastSeekAt = 0;
  let uiRafId = 0;
  let scrubRafId = 0;
  let scrollIdleTimer = 0;
  let seekRetryTimer = 0;
  let scrubScrollRange = 1;
  let scrubEnabled = false;
  let configured = false;
  let scrolling = false;

  const SCRUB_FPS = 30;
  const SEEK_INTERVAL_MS = 42;
  const MIN_SEEK_DELTA_SECONDS = 0.02;
  const SCROLL_IDLE_MS = 90;
  const END_SNAP_THRESHOLD = 0.22;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const ease = (value) => value * value * (3 - 2 * value);

  const onMediaQueryChange = (query, handler) => {
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", handler);
    } else if (typeof query.addListener === "function") {
      query.addListener(handler);
    }
  };

  const updateScrubScrollRange = () => {
    const doc = document.documentElement;
    const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
    const lastSnap = snapSections[snapSections.length - 1];
    scrubScrollRange = lastSnap
      ? clamp(lastSnap.offsetTop, 1, maxScroll)
      : maxScroll;
  };

  const getScrollProgress = () => {
    const doc = document.documentElement;
    const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
    const endThreshold = Math.min(280, window.innerHeight * END_SNAP_THRESHOLD);

    if (maxScroll - window.scrollY <= endThreshold) {
      return 1;
    }

    return clamp(window.scrollY / scrubScrollRange, 0, 1);
  };

  const shouldScrub = () => !reducedMotion.matches;

  const quantizeTime = (time) => Math.round(time * SCRUB_FPS) / SCRUB_FPS;

  const updateTargetTime = () => {
    if (!duration) {
      targetTime = 0;
      return;
    }

    targetTime = getScrollProgress() * Math.max(0, duration - 0.08);
  };

  const updateLoopFade = (time) => {
    if (!videoStage || !duration || reducedMotion.matches) {
      videoStage?.style.setProperty("--cs-loop-fade", "0");
      return;
    }

    const fadeWindow = Math.min(1.05, duration * 0.16);
    const endFade = time > duration - fadeWindow ? (time - (duration - fadeWindow)) / fadeWindow : 0;
    const opacity = ease(clamp(endFade, 0, 1)) * 0.42;
    videoStage.style.setProperty("--cs-loop-fade", opacity.toFixed(3));
  };

  const updateDebugPanel = () => {
    if (!debugPanel || !video) {
      return;
    }

    const scrollProgress = getScrollProgress();
    debugPanel.textContent = [
      `scrub: ${scrubEnabled ? "on" : "off"}`,
      `progress: ${(scrollProgress * 100).toFixed(1)}%`,
      `target: ${targetTime.toFixed(2)}s`,
      `current: ${video.currentTime.toFixed(2)}s`,
      `duration: ${duration.toFixed(2)}s`,
      `range: ${Math.round(scrubScrollRange)}px`,
      `ready: ${video.readyState}`,
      `saveData: ${saveData ? "yes" : "no"}`,
      `reducedMotion: ${reducedMotion.matches ? "yes" : "no"}`
    ].join(" | ");
  };

  const writeVideoTime = (time, force = false) => {
    if (!video || !duration) {
      return;
    }

    const maxTime = Math.max(0, duration - 0.06);
    const safeTime = clamp(force ? time : quantizeTime(time), 0, maxTime);
    const now = performance.now();

    if (!force) {
      const tooSoon = now - lastSeekAt < SEEK_INTERVAL_MS;
      const tooSmall = Math.abs(safeTime - lastWrittenTime) < MIN_SEEK_DELTA_SECONDS;

      if (tooSmall) {
        return;
      }

      if (tooSoon) {
        const wait = tooSoon ? Math.max(12, SEEK_INTERVAL_MS - (now - lastSeekAt)) : 24;
        scheduleScrubRetry(wait);
        return;
      }
    }

    try {
      // Precise currentTime writes are reliable with the all-keyframe scrub asset.
      video.currentTime = safeTime;
      lastWrittenTime = safeTime;
      lastSeekAt = now;
      updateLoopFade(safeTime);
      updateDebugPanel();
    } catch (error) {
      scrubEnabled = false;
      page?.classList.add("cs-scrub-disabled");
      updateDebugPanel();
    }
  };

  const updateUiFrame = () => {
    uiRafId = 0;

    const scrollProgress = getScrollProgress();

    if (progressBar) {
      progressBar.style.transform = `scaleX(${scrollProgress})`;
    }

    if (nav) {
      nav.classList.toggle("cs-is-scrolled", window.scrollY > 24);
    }

    if (page) {
      const shift = reducedMotion.matches ? 0 : (scrollProgress - 0.5) * 54;
      const scale = 1.035 + scrollProgress * 0.014;
      page.style.setProperty("--cs-video-shift", `${shift}px`);
      page.style.setProperty("--cs-video-scale", scale.toFixed(4));
    }

    updateTargetTime();
    updateDebugPanel();
  };

  const requestUiFrame = () => {
    if (!uiRafId) {
      uiRafId = window.requestAnimationFrame(updateUiFrame);
    }
  };

  const updateScrubFrame = () => {
    scrubRafId = 0;

    if (!scrubEnabled || !duration) {
      return;
    }

    updateTargetTime();
    writeVideoTime(targetTime);
  };

  const requestScrubFrame = () => {
    if (seekRetryTimer) {
      window.clearTimeout(seekRetryTimer);
      seekRetryTimer = 0;
    }

    if (!scrubRafId) {
      scrubRafId = window.requestAnimationFrame(updateScrubFrame);
    }
  };

  const scheduleScrubRetry = (delay) => {
    if (seekRetryTimer || scrubRafId) {
      return;
    }

    seekRetryTimer = window.setTimeout(() => {
      seekRetryTimer = 0;
      requestScrubFrame();
    }, delay);
  };

  const settleAfterScroll = () => {
    scrolling = false;
    document.body.classList.remove("cs-is-scrolling");
    resumeVisiblePreviewVideos();

    if (!scrubEnabled || !duration) {
      return;
    }

    updateTargetTime();
    window.clearTimeout(seekRetryTimer);
    seekRetryTimer = 0;
    writeVideoTime(targetTime, true);
  };

  const handleScroll = () => {
    if (!scrolling) {
      pausePreviewVideos();
    }

    scrolling = true;
    document.body.classList.add("cs-is-scrolling");
    requestUiFrame();
    requestScrubFrame();

    window.clearTimeout(scrollIdleTimer);
    scrollIdleTimer = window.setTimeout(settleAfterScroll, SCROLL_IDLE_MS);
  };

  const configureVideo = () => {
    if (!video) {
      return;
    }

    video.loop = false;
    video.muted = true;
    video.pause();
    video.playbackRate = 1;

    duration = Number.isFinite(video.duration) ? video.duration : 0;
    scrubEnabled = shouldScrub() && duration > 0;
    configured = true;
    updateScrubScrollRange();

    page?.classList.toggle("cs-scrub-disabled", !scrubEnabled);
    updateTargetTime();
    lastWrittenTime = -1;
    lastSeekAt = 0;
    window.clearTimeout(seekRetryTimer);
    seekRetryTimer = 0;

    if (duration > 0) {
      writeVideoTime(scrubEnabled ? targetTime : Math.min(0.1, duration), true);
    }

    requestUiFrame();
  };

  const setupReveal = () => {
    if (reducedMotion.matches || !("IntersectionObserver" in window)) {
      revealItems.forEach((item) => item.classList.add("cs-is-visible"));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("cs-is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.16, rootMargin: "0px 0px -8% 0px" }
    );

    revealItems.forEach((item) => observer.observe(item));
  };

  const setupPreviewVideos = () => {
    if (!previewVideos.length || saveData) {
      return;
    }

    if (!("IntersectionObserver" in window)) {
      previewVideos.forEach((preview) => {
        visiblePreviewVideos.add(preview);
        preview.play().catch(() => {});
      });
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const preview = entry.target;
          if (entry.isIntersecting) {
            visiblePreviewVideos.add(preview);
          } else {
            visiblePreviewVideos.delete(preview);
          }

          if (entry.isIntersecting && !reducedMotion.matches && !scrolling) {
            preview.play().catch(() => {});
          } else {
            preview.pause();
          }
        });
      },
      { threshold: 0.35 }
    );

    previewVideos.forEach((preview) => observer.observe(preview));
  };

  const pausePreviewVideos = () => {
    previewVideos.forEach((preview) => preview.pause());
  };

  const resumeVisiblePreviewVideos = () => {
    if (saveData || reducedMotion.matches) {
      return;
    }

    visiblePreviewVideos.forEach((preview) => {
      preview.play().catch(() => {});
    });
  };

  const closeMenu = () => {
    if (!toggle || !mobileMenu) {
      return;
    }

    document.body.classList.remove("cs-menu-open");
    toggle.classList.remove("cs-is-open");
    toggle.setAttribute("aria-label", "Open navigation");
    mobileMenu.classList.remove("cs-is-open");
  };

  const setupMenu = () => {
    if (!toggle || !mobileMenu) {
      return;
    }

    toggle.addEventListener("click", () => {
      const isOpen = mobileMenu.classList.toggle("cs-is-open");
      document.body.classList.toggle("cs-menu-open", isOpen);
      toggle.classList.toggle("cs-is-open", isOpen);
      toggle.setAttribute("aria-label", isOpen ? "Close navigation" : "Open navigation");
    });

    mobileMenu.addEventListener("click", (event) => {
      if (event.target instanceof HTMLAnchorElement) {
        closeMenu();
      }
    });
  };

  const setupDebug = () => {
    if (!debugEnabled) {
      return;
    }

    debugPanel = document.createElement("div");
    debugPanel.className = "cs-debug";
    debugPanel.setAttribute("aria-hidden", "true");
    document.body.appendChild(debugPanel);
    updateDebugPanel();
  };

  window.addEventListener("scroll", handleScroll, { passive: true });
  window.addEventListener(
    "resize",
    () => {
      updateScrubScrollRange();
      requestUiFrame();
      requestScrubFrame();
    },
    { passive: true }
  );
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      video?.pause();
    }
  });

  onMediaQueryChange(reducedMotion, configureVideo);

  if (video) {
    video.addEventListener("loadedmetadata", configureVideo, { once: true });
    video.addEventListener("error", () => {
      scrubEnabled = false;
      page?.classList.add("cs-scrub-disabled");
    });
    video.load();

    if (video.readyState >= 1 && !configured) {
      configureVideo();
    }
  }

  setupReveal();
  setupPreviewVideos();
  setupMenu();
  setupDebug();
  updateScrubScrollRange();
  requestUiFrame();
})();
