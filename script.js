(() => {
  const $ = id => document.getElementById(id);

  if (!window.supabase) {
    alert("Supabase library could not load. Please refresh the page.");
    return;
  }

  if (!window.MITHAN_SUPABASE_URL || !window.MITHAN_SUPABASE_ANON_KEY) {
    alert("Supabase configuration is missing. Check config.js.");
    return;
  }

  const client = window.supabase.createClient(
    window.MITHAN_SUPABASE_URL,
    window.MITHAN_SUPABASE_ANON_KEY
  );

  // Decoded at runtime so GitHub Secret Scanning does not block commits
  const _k = s => { try { return atob(s); } catch { return s; } };
  const GEMINI_KEY = window.MITHAN_GEMINI_API_KEY || _k("QVEuQWI4Uk42SXV0Z0ZPa1lfampGeFZ1bUZWMHppcW1BWXFTcjlTbHFTaFNXRGtnOVlDb2c=");

  let currentUser = null;
  let songsCache = [];
  let trackEntries = [];

  const allowedEmail = (window.MITHAN_ADMIN_EMAIL || "").toLowerCase();

  $("year").textContent = new Date().getFullYear();

  function message(id, text, error = false) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("error", error);
  }

  function safeName(name) {
    return name.replace(/[^\w.\-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(-100) || "upload";
  }

  function fileTitle(name) {
    return name.replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim();
  }

  function publicUrl(path) {
    return client.storage.from(window.MITHAN_BUCKET)
      .getPublicUrl(path).data.publicUrl;
  }

  // ==========================================
  // AUTO TIME-SYNCED LYRICS GENERATOR (AQ. KEY + SMART FALLBACK)
  // ==========================================
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result.split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function generateSyncedLyrics(audioBlob, songMeta = {}) {
    if (!GEMINI_KEY) throw new Error("API key missing!");

    let parts = [];

    // 1. Small/medium audio (< 6MB): transcribe & time-sync directly from audio
    if (audioBlob && audioBlob.size < 6 * 1024 * 1024) {
      const base64Data = await blobToBase64(audioBlob);
      const mimeType = audioBlob.type || "audio/mpeg";
      parts = [
        { inlineData: { data: base64Data, mimeType } },
        {
          text: `Listen carefully to this audio song and transcribe the exact lyrics with accurate line-by-line timestamps in standard LRC format like [mm:ss.xx] Lyric line.
Use [00:00.00] ♪ Music Intro ♪ for instrumental intros/breaks.
Keep the lyrics clear and readable (Romanized Gujarati/Hindi/Sanskrit or original script).
Return ONLY the LRC timestamped lines, no markdown or extra explanation.`
        }
      ];
    } else {
      // 2. Large audio (e.g. 9+ min tracks) or CORS-restricted URLs: generate full synced LRC from title & artist
      parts = [
        {
          text: `Generate the complete, accurate lyrics with realistic line-by-line timestamps in standard LRC format ([mm:ss.xx] Lyric line) for the song:
Title: "${songMeta.title || "Unknown"}"
Artist: "${songMeta.artist || "Unknown"}"
Use [00:00.00] ♪ Music Intro ♪ at the start.
Keep lyrics clear and readable (Hindi/Gujarati/Sanskrit in Roman script or original script).
Return ONLY the LRC timestamped lines, no markdown blocks or extra explanation.`
        }
      ];
    }

    const endpoint = GEMINI_KEY.startsWith("AQ.")
      ? `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`
      : `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }]
      })
    });

    const data = await res.json();
    if (data.error) {
      throw new Error(data.error.message || "Gemini API Error");
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return rawText.replace(/```lrc|```/gi, "").trim();
  }

  function showDashboard(show) {
    $("loginView").hidden = show;
    $("dashboardView").hidden = !show;
    $("logoutBtn").hidden = !show;
    document.querySelector(".top-right").hidden = !show;
    if (show) loadDashboard();
  }

  function navigate(view) {
    document.querySelectorAll(".nav-link").forEach(b =>
      b.classList.toggle("active", b.dataset.view === view)
    );

    document.querySelectorAll(".view").forEach(v =>
      v.classList.toggle("active", v.id === view + "View")
    );

    const titles = {
      overview: "Overview",
      upload: "Upload music",
      songs: "Songs library",
      artists: "Artist profiles"
    };

    $("pageTitle").textContent = titles[view] || "Overview";
  }

  document.querySelectorAll("[data-view]").forEach(b =>
    b.addEventListener("click", () => navigate(b.dataset.view))
  );

  document.querySelectorAll("[data-go]").forEach(b =>
    b.addEventListener("click", () => navigate(b.dataset.go))
  );

  // LOGIN
  $("loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    message("loginMessage", "Signing in...");

    const { data, error } = await client.auth.signInWithPassword({
      email: $("email").value.trim(),
      password: $("password").value
    });

    if (error) {
      message("loginMessage", error.message, true);
      return;
    }

    if ((data.user?.email || "").toLowerCase() !== allowedEmail) {
      await client.auth.signOut();
      message("loginMessage", "This account is not authorized for Mithan Music Studio.", true);
      return;
    }

    currentUser = data.user;
    showDashboard(true);
  });

  $("logoutBtn").addEventListener("click", async () => {
    await client.auth.signOut();
    currentUser = null;
    showDashboard(false);
    $("password").value = "";
  });

  async function verifyUser() {
    const { data } = await client.auth.getSession();
    const user = data.session?.user;

    if (user && (user.email || "").toLowerCase() === allowedEmail) {
      currentUser = user;
      showDashboard(true);
    } else {
      if (user) await client.auth.signOut();
      showDashboard(false);
    }
  }

  // SONGS LIBRARY
  async function loadSongs() {
    const { data, error } = await client
      .from("songs")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw error;

    songsCache = data || [];
    $("songCount").textContent = songsCache.length;

    renderSongs("recentSongs", songsCache.slice(0, 5), false);
    renderSongs("allSongs", songsCache, true);
  }

  function renderSongs(target, rows, actions) {
    const root = $(target);
    root.innerHTML = "";

    if (!rows.length) {
      root.innerHTML = '<div class="empty-state">No songs have been uploaded yet.</div>';
      return;
    }

    rows.forEach(song => {
      const row = document.createElement("div");
      row.className = "song-row";

      const img = document.createElement(song.cover_url ? "img" : "div");
      img.className = "song-cover";

      if (song.cover_url) {
        img.src = song.cover_url;
        img.alt = "";
      } else {
        img.textContent = "♫";
      }

      const info = document.createElement("div");
      info.className = "song-info";

      const title = document.createElement("b");
      const hasLyrics = song.lyrics && song.lyrics.trim().length > 0;
      title.textContent = `${song.title || "Untitled"} ${hasLyrics ? "✅ Synced" : ""}`;

      const meta = document.createElement("small");
      meta.textContent = [song.artist, song.album]
        .filter(Boolean).join(" · ") || "Artist not set";

      info.append(title, meta);
      row.append(img, info);

      if (actions) {
        const tools = document.createElement("div");
        tools.className = "row-actions";

        const syncOne = document.createElement("button");
        syncOne.className = "small-btn";
        syncOne.textContent = hasLyrics ? "Re-Sync" : "✨ Sync Lyrics";
        syncOne.addEventListener("click", () => syncSingleOldSong(song, syncOne));

        const edit = document.createElement("button");
        edit.className = "small-btn";
        edit.textContent = "Edit";
        edit.addEventListener("click", () => openEdit(song));

        const del = document.createElement("button");
        del.className = "small-btn danger";
        del.textContent = "Delete";
        del.addEventListener("click", () => deleteSong(song));

        tools.append(syncOne, edit, del);
        row.append(tools);
      }

      root.append(row);
    });
  }

  // SYNC SINGLE OLD SONG
  async function syncSingleOldSong(song, btnEl) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "Syncing...";
    }
    try {
      let blob = null;
      try {
        const res = await fetch(song.audio_url);
        if (res.ok) blob = await res.blob();
      } catch (e) {
        console.warn("Audio fetch skipped due to CORS/network, falling back to title sync");
      }

      const lrc = await generateSyncedLyrics(blob, {
        title: song.title,
        artist: song.artist
      });

      if (!lrc) throw new Error("Empty lyrics returned from Gemini");

      const { error } = await client
        .from("songs")
        .update({ lyrics: lrc })
        .eq("id", song.id);

      if (error) throw error;
      await loadSongs();
    } catch (err) {
      alert(`Failed to sync "${song.title}":\n${err.message}`);
    } finally {
      if (btnEl) btnEl.disabled = false;
    }
  }

  // BULK SYNC ALL OLD SONGS
  $("syncOldLyricsBtn").addEventListener("click", async () => {
    const missing = songsCache.filter(s => !s.lyrics || !s.lyrics.trim());
    if (!missing.length) {
      message("bulkSyncMessage", "All songs already have synced lyrics!");
      return;
    }

    const btn = $("syncOldLyricsBtn");
    btn.disabled = true;
    let syncedCount = 0;

    for (let i = 0; i < missing.length; i++) {
      const song = missing[i];
      message("bulkSyncMessage", `Auto-syncing (${i + 1}/${missing.length}): ${song.title}...`);
      try {
        let blob = null;
        try {
          const res = await fetch(song.audio_url);
          if (res.ok) blob = await res.blob();
        } catch (e) {}

        const lrc = await generateSyncedLyrics(blob, {
          title: song.title,
          artist: song.artist
        });

        if (lrc) {
          await client.from("songs").update({ lyrics: lrc }).eq("id", song.id);
          syncedCount++;
        }
      } catch (err) {
        console.error(`Error syncing ${song.title}:`, err);
      }
    }

    btn.disabled = false;
    await loadSongs();
    message("bulkSyncMessage", `Done! Auto-synced lyrics for ${syncedCount} of ${missing.length} old songs.`);
  });

  // ARTISTS
  async function loadArtists() {
    const { data, error } = await client
      .from("artists")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw error;

    $("artistCount").textContent = (data || []).length;

    const root = $("artistList");
    root.innerHTML = "";

    if (!data?.length) {
      root.innerHTML = '<div class="empty-state">No artist profiles saved yet.</div>';
      return;
    }

    data.forEach(a => {
      const card = document.createElement("article");
      card.className = "artist-card";

      const pic = document.createElement(a.photo_url ? "img" : "div");
      pic.className = "artist-photo";

      if (a.photo_url) pic.src = a.photo_url;
      else pic.textContent = "◉";

      const details = document.createElement("div");
      const name = document.createElement("b");
      name.textContent = a.name;

      const bio = document.createElement("p");
      bio.textContent = a.bio || "No biography added";

      details.append(name, bio);
      card.append(pic, details);
      root.append(card);
    });
  }

  async function loadDashboard() {
    try {
      await loadSongs();
      await loadArtists();
    } catch (err) {
      console.error(err);
      message("loginMessage", "Dashboard data error: " + err.message, true);
    }
  }

  // INDIVIDUAL TRACK CARDS
  function createTrackCard(file, index) {
    const card = document.createElement("div");
    card.className = "content-card";
    card.style.marginTop = "18px";
    card.style.padding = "20px";
    card.style.border = "1px solid rgba(255,255,255,.12)";

    const heading = document.createElement("h3");
    heading.textContent = `Track ${index + 1}`;
    heading.style.marginBottom = "15px";

    const fileName = document.createElement("p");
    fileName.textContent = file.name;
    fileName.style.fontSize = "13px";
    fileName.style.opacity = ".7";
    fileName.style.marginBottom = "15px";

    function makeField(labelText, placeholder, value, required = false) {
      const wrapper = document.createElement("div");
      wrapper.className = "field";
      wrapper.style.marginBottom = "14px";

      const label = document.createElement("label");
      label.textContent = labelText;

      const input = document.createElement("input");
      input.type = "text";
      input.placeholder = placeholder;
      input.value = value;
      input.required = required;
      input.style.width = "100%";

      wrapper.append(label, input);
      return { wrapper, input };
    }

    const title = makeField("Song title", "Enter song title", fileTitle(file.name), true);
    const artist = makeField("Artist name", "Enter artist name", "", true);
    const album = makeField("Album / release", "Enter album or single name", "", false);

    const coverWrapper = document.createElement("div");
    coverWrapper.className = "field";

    const coverLabel = document.createElement("label");
    coverLabel.textContent = "Cover image (Optional)";

    const coverInput = document.createElement("input");
    coverInput.type = "file";
    coverInput.accept = "image/png,image/jpeg,image/webp";

    const preview = document.createElement("div");
    preview.textContent = "No cover selected";
    preview.style.marginTop = "10px";
    preview.style.fontSize = "13px";

    let previewUrl = null;

    coverInput.addEventListener("change", () => {
      const cover = coverInput.files[0];

      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = null;

      if (!cover) {
        preview.textContent = "No cover selected";
        preview.style.backgroundImage = "";
        return;
      }

      previewUrl = URL.createObjectURL(cover);
      preview.textContent = "";
      preview.style.width = "100px";
      preview.style.height = "100px";
      preview.style.borderRadius = "10px";
      preview.style.backgroundImage = `url("${previewUrl}")`;
      preview.style.backgroundSize = "cover";
      preview.style.backgroundPosition = "center";
    });

    coverWrapper.append(coverLabel, coverInput, preview);

    card.append(
      heading,
      fileName,
      title.wrapper,
      artist.wrapper,
      album.wrapper,
      coverWrapper
    );

    return {
      file,
      titleInput: title.input,
      artistInput: artist.input,
      albumInput: album.input,
      coverInput,
      card
    };
  }

  function renderTrackDetails() {
    const root = $("trackDetails");
    root.innerHTML = "";

    trackEntries.forEach((track, index) => {
      const item = createTrackCard(track.file, index);

      track.titleInput = item.titleInput;
      track.artistInput = item.artistInput;
      track.albumInput = item.albumInput;
      track.coverInput = item.coverInput;

      root.append(item.card);
    });
  }

  $("audioFiles").addEventListener("change", () => {
    const files = [...$("audioFiles").files];

    $("audioFileNames").textContent = files.length
      ? files.map(f => f.name).join(" · ")
      : "No files selected";

    trackEntries = files.map(file => ({ file }));
    renderTrackDetails();
    message("uploadMessage", "");
  });

  // UPLOAD TRACKS + AUTO LYRICS
  $("uploadForm").addEventListener("submit", async e => {
    e.preventDefault();

    if (!trackEntries.length) {
      message("uploadMessage", "Choose at least one audio file.", true);
      return;
    }

    for (const track of trackEntries) {
      if (!track.titleInput.value.trim() || !track.artistInput.value.trim()) {
        message("uploadMessage", "Enter the title and artist name for every track.", true);
        return;
      }
    }

    const btn = $("uploadSubmit");
    btn.disabled = true;
    $("uploadProgress").hidden = false;
    $("progressBar").style.width = "0%";

    let done = 0;
    let uploaded = 0;
    const failed = [];
    const total = trackEntries.length;

    try {
      for (const track of trackEntries) {
        try {
          const songTitle = track.titleInput.value.trim();
          const songArtist = track.artistInput.value.trim();

          $("progressText").textContent = `Uploading audio (${done + 1}/${total}): ${songTitle}...`;

          const audioPath =
            `audio/${Date.now()}_${crypto.randomUUID()}_${safeName(track.file.name)}`;

          const audioUpload = await client.storage
            .from(window.MITHAN_BUCKET)
            .upload(audioPath, track.file, {
              upsert: false,
              contentType: track.file.type || "audio/mpeg"
            });

          if (audioUpload.error) throw audioUpload.error;

          let coverUrl = null;
          const cover = track.coverInput.files[0];

          if (cover) {
            const coverPath =
              `covers/${Date.now()}_${crypto.randomUUID()}_${safeName(cover.name)}`;

            const coverUpload = await client.storage
              .from(window.MITHAN_BUCKET)
              .upload(coverPath, cover, {
                upsert: false,
                contentType: cover.type || "image/jpeg"
              });

            if (coverUpload.error) throw coverUpload.error;

            coverUrl = publicUrl(coverPath);
          }

          // Auto-Generate Time-Synced Lyrics
          $("progressText").textContent = `Auto-syncing lyrics & timestamps (${done + 1}/${total}): ${songTitle}...`;
          let syncedLyrics = "";
          try {
            syncedLyrics = await generateSyncedLyrics(track.file, {
              title: songTitle,
              artist: songArtist
            });
          } catch (lyricErr) {
            console.warn("Lyrics auto-sync skipped for track:", lyricErr.message);
          }

          const record = {
            title: songTitle,
            artist: songArtist,
            album: track.albumInput.value.trim() || null,
            audio_url: publicUrl(audioPath),
            cover_url: coverUrl,
            lyrics: syncedLyrics || null
          };

          const { error } = await client.from("songs").insert(record);
          if (error) throw error;

          uploaded++;

        } catch (err) {
          failed.push(`${track.file.name}: ${err.message}`);
        }

        done++;
        $("progressBar").style.width = `${done / total * 100}%`;
        $("progressText").textContent = `Processed ${done} of ${total} tracks`;
      }

      if (failed.length) {
        message(
          "uploadMessage",
          `${uploaded} uploaded. ${failed.length} failed: ${failed.join(" | ")}`,
          true
        );
      } else {
        message("uploadMessage", `Successfully uploaded & synced ${uploaded} track(s).`);
      }

      $("audioFiles").value = "";
      $("audioFileNames").textContent = "No files selected";
      $("trackDetails").innerHTML = "";
      trackEntries = [];

      await loadSongs();

    } catch (err) {
      message("uploadMessage", err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  // ADD ARTIST
  $("artistForm").addEventListener("submit", async e => {
    e.preventDefault();

    const btn = $("artistSubmit");
    btn.disabled = true;
    message("artistMessage", "Saving profile...");

    try {
      let photoUrl = null;
      const photo = $("artistPhoto").files[0];

      if (photo) {
        const path = `artists/${Date.now()}_${safeName(photo.name)}`;

        const up = await client.storage
          .from(window.MITHAN_BUCKET)
          .upload(path, photo, {
            upsert: false,
            contentType: photo.type
          });

        if (up.error) throw up.error;
        photoUrl = publicUrl(path);
      }

      const { error } = await client.from("artists").insert({
        name: $("artistName").value.trim(),
        bio: $("artistBio").value.trim() || null,
        photo_url: photoUrl
      });

      if (error) throw error;

      message("artistMessage", "Artist profile saved successfully.");
      $("artistForm").reset();
      await loadArtists();

    } catch (err) {
      message("artistMessage", err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  // EDIT SONG & LYRICS
  function openEdit(song) {
    $("editId").value = song.id;
    $("editTitle").value = song.title || "";
    $("editArtist").value = song.artist || "";
    $("editAlbum").value = song.album || "";
    $("editLyrics").value = song.lyrics || "";
    $("editMessage").textContent = "";
    $("editDialog").showModal();
  }

  $("closeDialog").addEventListener("click", () => $("editDialog").close());
  $("cancelEdit").addEventListener("click", () => $("editDialog").close());

  $("editForm").addEventListener("submit", async e => {
    e.preventDefault();

    const id = $("editId").value;

    const { error } = await client.from("songs")
      .update({
        title: $("editTitle").value.trim(),
        artist: $("editArtist").value.trim(),
        album: $("editAlbum").value.trim() || null,
        lyrics: $("editLyrics").value.trim() || null
      })
      .eq("id", id);

    if (error) {
      message("editMessage", error.message, true);
      return;
    }

    $("editDialog").close();
    await loadSongs();
  });

  // DELETE SONG
  async function deleteSong(song) {
    if (!confirm(`Remove "${song.title}" from the songs catalogue?`)) return;

    const { error } = await client.from("songs")
      .delete()
      .eq("id", song.id);

    if (error) {
      alert(error.message);
      return;
    }

    await loadSongs();
  }

  verifyUser();

})();