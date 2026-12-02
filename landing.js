/* ==========================================================================
   课堂助手 · 落地页交互
   1) 背景星空 canvas
   2) Hero 3D 姓名球（斐波那契球面 + 每帧投影，避免背面文字反写）
   3) 滚动进场动画 + 卡片光斑跟随
   ========================================================================== */
(function () {
  "use strict";

  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------- 1. 背景星空 ---------------- */
  function initStarfield() {
    var cvs = document.getElementById("bg-stars");
    if (!cvs) return;
    var ctx = cvs.getContext("2d");
    var stars = [];
    var w = 0, h = 0, dpr = 1;
    var raf = 0;

    function build() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = cvs.clientWidth;
      h = cvs.clientHeight;
      cvs.width = Math.floor(w * dpr);
      cvs.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      var count = Math.min(220, Math.max(70, Math.floor((w * h) / 9000)));
      stars = [];
      for (var i = 0; i < count; i++) {
        stars.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: Math.random() * 1.35 + 0.35,
          a: Math.random() * 0.55 + 0.2,
          tw: Math.random() * Math.PI * 2,
          sp: Math.random() * 0.35 + 0.08,
          drift: Math.random() * 0.12 + 0.02,
          hue: Math.random() < 0.28 ? "167,139,250" : "150,232,255"
        });
      }
    }

    function draw(t) {
      ctx.clearRect(0, 0, w, h);
      for (var i = 0; i < stars.length; i++) {
        var s = stars[i];
        s.tw += 0.012;
        s.y += s.drift;
        if (s.y > h + 4) { s.y = -4; s.x = Math.random() * w; }
        var alpha = s.a * (0.6 + 0.4 * Math.sin(s.tw * s.sp + i));
        ctx.beginPath();
        ctx.fillStyle = "rgba(" + s.hue + "," + alpha.toFixed(3) + ")";
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
        // 亮星带光晕
        if (s.r > 1.2) {
          ctx.beginPath();
          ctx.fillStyle = "rgba(" + s.hue + "," + (alpha * 0.16).toFixed(3) + ")";
          ctx.arc(s.x, s.y, s.r * 3.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      raf = requestAnimationFrame(draw);
    }

    build();
    if (reduceMotion) {
      draw(0);
      cancelAnimationFrame(raf);
    } else {
      raf = requestAnimationFrame(draw);
    }

    var rt = 0;
    window.addEventListener("resize", function () {
      clearTimeout(rt);
      rt = setTimeout(function () { build(); }, 180);
    });
  }

  /* ---------------- 2. Hero 3D 姓名球 ---------------- */
  var NAMES = [
    "张伟", "王芳", "李娜", "刘洋", "陈静", "杨帆", "赵敏", "黄磊",
    "周涛", "吴倩", "徐磊", "孙悦", "马超", "朱婷", "胡歌", "郭静",
    "何洁", "高远", "林曦", "罗阳", "郑爽", "梁静", "谢楠", "宋佳",
    "唐嫣", "许巍", "邓超", "冯瑶", "曹阳", "彭宇", "曾毅", "萧然",
    "田甜", "董浩", "袁泉", "潘玮", "蒋雯", "蔡徐", "余华", "杜鹃"
  ];

  function initHeroSphere() {
    var ball = document.getElementById("hero-ball");
    var wrap = ball && ball.parentElement;
    var caption = document.getElementById("hero-caption");
    if (!ball || !wrap) return;

    var COUNT = 36;
    var items = [];
    var R = 100;

    // 斐波那契球面均匀分布
    var golden = Math.PI * (3 - Math.sqrt(5));
    for (var i = 0; i < COUNT; i++) {
      var y = 1 - (i / (COUNT - 1)) * 2;
      var rad = Math.sqrt(Math.max(0, 1 - y * y));
      var theta = i * golden;
      var el = document.createElement("span");
      el.className = "stage-chip";
      el.textContent = NAMES[i % NAMES.length];
      ball.appendChild(el);
      items.push({
        el: el,
        x: Math.cos(theta) * rad,
        y: y,
        z: Math.sin(theta) * rad
      });
    }

    function measure() {
      var rect = wrap.getBoundingClientRect();
      R = Math.max(60, Math.min(rect.width, rect.height) * 0.44);
    }
    measure();

    var angleY = 0;
    var tilt = -0.28;
    var PERSP = 900;
    var raf = 0;
    var last = 0;

    var cosT = Math.cos(tilt), sinT = Math.sin(tilt);
    var cosY = 1, sinY = 0;

    function render() {
      cosY = Math.cos(angleY);
      sinY = Math.sin(angleY);

      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        // 绕 Y 轴旋转
        var x1 = it.x * cosY + it.z * sinY;
        var z1 = -it.x * sinY + it.z * cosY;
        // 绕 X 轴倾斜
        var y2 = it.y * cosT - z1 * sinT;
        var z2 = it.y * sinT + z1 * cosT;

        var scale = PERSP / (PERSP - z2 * R);
        if (scale < 0.35) scale = 0.35;

        var sx = x1 * R * scale;
        var sy = y2 * R * scale;

        var depth = (z2 + 1) / 2;                     // 0(远) .. 1(近)
        var opacity = 0.22 + depth * 0.78;
        var blur = depth < 0.45 ? (0.45 - depth) * 1.6 : 0;

        it.el.style.transform =
          "translate(-50%,-50%) translate3d(" + sx.toFixed(2) + "px," +
          sy.toFixed(2) + "px,0) scale(" + (scale * 0.86).toFixed(3) + ")";
        it.el.style.opacity = opacity.toFixed(3);
        it.el.style.zIndex = String(Math.round(depth * 100));
        it.el.style.filter = blur > 0.05 ? "blur(" + blur.toFixed(2) + "px)" : "none";
      }
    }

    function loop(ts) {
      if (!last) last = ts;
      var dt = Math.min(64, ts - last);
      last = ts;
      angleY += dt * 0.00042;           // 约 26s 一圈
      render();
      raf = requestAnimationFrame(loop);
    }

    render();
    if (!reduceMotion) raf = requestAnimationFrame(loop);

    // 高亮轮播
    var hotIdx = -1;
    function pickHot() {
      if (hotIdx >= 0 && items[hotIdx]) items[hotIdx].el.classList.remove("hot");
      hotIdx = Math.floor(Math.random() * items.length);
      items[hotIdx].el.classList.add("hot");
      if (caption) {
        caption.style.opacity = "0";
        setTimeout(function () {
          caption.textContent = items[hotIdx].el.textContent;
          caption.style.opacity = "1";
        }, 180);
      }
    }
    if (!reduceMotion) {
      setTimeout(pickHot, 900);
      setInterval(pickHot, 2800);
    } else {
      pickHot();
    }

    var rt = 0;
    window.addEventListener("resize", function () {
      clearTimeout(rt);
      rt = setTimeout(function () {
        measure();
        render();
      }, 180);
    });
  }

  /* ---------------- 3. 滚动进场 + 卡片光斑 ---------------- */
  function initMotion() {
    var targets = document.querySelectorAll(
      ".section-head, .feature, .step, .faq details, .cta-band > h2, .cta-band > p, .cta-band .hero-actions"
    );
    if (!("IntersectionObserver" in window) || reduceMotion) {
      Array.prototype.forEach.call(targets, function (el) { el.classList.add("reveal", "in"); });
    } else {
      Array.prototype.forEach.call(targets, function (el, i) {
        el.classList.add("reveal");
        el.style.transitionDelay = Math.min(300, (i % 6) * 60) + "ms";
      });
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            en.target.classList.add("in");
            io.unobserve(en.target);
          }
        });
      }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
      Array.prototype.forEach.call(targets, function (el) { io.observe(el); });
    }

    // 卡片光斑跟随
    var cards = document.querySelectorAll(".feature");
    Array.prototype.forEach.call(cards, function (card) {
      card.addEventListener("pointermove", function (e) {
        var r = card.getBoundingClientRect();
        card.style.setProperty("--mx", ((e.clientX - r.left) / r.width * 100).toFixed(1) + "%");
        card.style.setProperty("--my", ((e.clientY - r.top) / r.height * 100).toFixed(1) + "%");
      });
    });
  }

  function boot() {
    initStarfield();
    initHeroSphere();
    initMotion();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
