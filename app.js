$(function () {
  "use strict";

  var DEFAULT_ORIGIN = "ez_zahra";
  var DEFAULT_DEST = "megrine";
  var JSON_URL = "./banlieue_tunis_hiver_2026_2027.json";
  var MAX_RESULTS = 5;
  var MAX_LOOKAHEAD_DAYS = 8;

  // Fixed Tunisian public holidays during the 2026-2027 timetable window.
  // Movable lunar holidays (Eid al-Fitr, Eid al-Adha, Mouled, Ras El Am)
  // can be toggled via the "Public holiday" checkbox.
  var FIXED_PUBLIC_HOLIDAYS = {
    "2026-10-15": "Evacuation Day",
    "2026-12-17": "Revolution Day",
    "2027-01-01": "New Year's Day",
    "2027-03-20": "Independence Day",
    "2027-04-09": "Martyrs' Day",
    "2027-05-01": "Labour Day"
  };

  var STATE = {
    data: null,
    stationMap: {},
    holidayManualOverride: false,
    tickTimer: null,
    swapRotated: false,
    tableVisible: false,
    tableDirection: "erriadh_to_tunis",
    tableFilter: "ALL"
  };

  var $origin = $("#origin-select");
  var $dest = $("#dest-select");
  var $swapBtn = $("#swap-btn");
  var $useCurrent = $("#use-current-time");
  var $customWrap = $("#custom-datetime-wrap");
  var $customInput = $("#custom-datetime");
  var $holidayCheck = $("#is-holiday");
  var $holidayNote = $("#holiday-note");
  var $directionChip = $("#direction-chip");
  var $clockChip = $("#clock-chip");
  var $daytypeChip = $("#daytype-chip");
  var $resultsSubtitle = $("#results-subtitle");
  var $results = $("#results-container");
  var $legendGrid = $("#legend-grid");
  var $fallback = $("#load-fallback");
  var $toggleTableBtn = $("#toggle-table-btn");
  var $fullTableSection = $("#full-table-section");
  var $fullTableHead = $("#full-timetable thead");
  var $fullTableBody = $("#full-timetable tbody");
  var $tableCount = $("#table-count");

  // --- Helpers ---

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toDateKey(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function toDatetimeLocalValue(d) {
    return toDateKey(d) + "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function parseDatetimeLocal(str) {
    if (!str) return null;
    var parts = str.split("T");
    if (parts.length !== 2) return null;
    var dp = parts[0].split("-").map(Number);
    var tp = parts[1].split(":").map(Number);
    if (dp.length !== 3 || tp.length < 2) return null;
    var dt = new Date(dp[0], dp[1] - 1, dp[2], tp[0], tp[1], 0, 0);
    return isNaN(dt.getTime()) ? null : dt;
  }

  function timeStrToMinutes(hhmm) {
    var p = hhmm.split(":");
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function formatDuration(mins) {
    if (mins < 60) return mins + " min";
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    return m === 0 ? h + "h" : h + "h " + m + "m";
  }

  function formatCountdown(diffMins) {
    if (diffMins <= 0) return "Departing now";
    if (diffMins < 60) return "in " + diffMins + " min";
    var d = Math.floor(diffMins / 1440);
    var h = Math.floor((diffMins % 1440) / 60);
    var m = diffMins % 60;
    if (d > 0) {
      return h > 0 ? "in " + d + "d " + h + "h" : "in " + d + "d";
    }
    return m === 0 ? "in " + h + "h" : "in " + h + "h " + m + "m";
  }

  function escapeHtml(s) {
    return $("<div>").text(s == null ? "" : String(s)).html();
  }

  function formatReadableDate(d) {
    return d.toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric"
    });
  }

  function formatReadableTime(d) {
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function getDayLabel(offsetDays, dateObj, baseDate) {
    if (offsetDays === 0) return "Today";
    if (offsetDays === 1) return "Tomorrow";
    return dateObj.toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short"
    });
  }

  function getReferenceDate() {
    if ($useCurrent.is(":checked")) {
      return new Date();
    }
    var parsed = parseDatetimeLocal($customInput.val());
    return parsed || new Date();
  }

  function syncHolidayCheckboxForDate(refDate) {
    if (STATE.holidayManualOverride) return;
    var key = toDateKey(refDate);
    var holidayName = FIXED_PUBLIC_HOLIDAYS[key];
    $holidayCheck.prop("checked", Boolean(holidayName));
    if (holidayName) {
      $holidayNote.text("Detected: " + holidayName).removeClass("hidden");
    } else {
      $holidayNote.addClass("hidden").text("");
    }
  }

  function isHolidayOnDate(dateObj, refDateKey) {
    var key = toDateKey(dateObj);
    if (key === refDateKey) {
      return $holidayCheck.is(":checked");
    }
    return Boolean(FIXED_PUBLIC_HOLIDAYS[key]);
  }

  function trainRunsOnDate(train, dateObj, refDateKey) {
    var dow = dateObj.getDay(); // 0=Sun, 6=Sat
    var isSun = dow === 0;
    var isSat = dow === 6;
    var isHol = isHolidayOnDate(dateObj, refDateKey);

    if (isHol || isSun) {
      if (!train.runs_public_holidays && isHol) return false;
      if (!train.runs_sunday && isSun) return false;
      if (isSat && !train.runs_saturday) return false; // handles code D on a Saturday holiday
      return true;
    }
    if (isSat) {
      return Boolean(train.runs_saturday);
    }
    return Boolean(train.runs_weekdays);
  }

  function serviceBadgeClass(code) {
    if (code === "-") return "svc-daily";
    return "svc-" + code;
  }

  function serviceShortLabel(code) {
    switch (code) {
      case "-": return "Daily (-)";
      case "A": return "Type A";
      case "B": return "Holiday/Sun (B)";
      case "C": return "Mon–Fri (C)";
      case "D": return "Excl. Sat (D)";
      default: return code;
    }
  }

  // --- Initialization ---

  function initData(data) {
    STATE.data = data;
    STATE.stationMap = {};

    $fallback.addClass("hidden");

    // Populate metadata
    if (data.metadata) {
      $("#validity-badge").text(
        data.metadata.season_fr + " • 01 Sep 2026 – 30 Jun 2027"
      );
      $("#footer-meta").text(
        "SNCFT • " + data.metadata.title_fr + " (" + data.metadata.season_fr + ")"
      );
    }

    // Build station map and dropdowns (order: Erriadh -> Tunis Ville)
    var optionsHtml = "";
    data.stations.forEach(function (st) {
      STATE.stationMap[st.id] = st;
      optionsHtml +=
        '<option value="' + escapeHtml(st.id) + '">' +
        escapeHtml(st.name_fr) + " — " + escapeHtml(st.name_ar) +
        "</option>";
    });

    $origin.html(optionsHtml).prop("disabled", false);
    $dest.html(optionsHtml).prop("disabled", false);

    // Defaults: Ez-Zahra -> Megrine
    if (STATE.stationMap[DEFAULT_ORIGIN]) $origin.val(DEFAULT_ORIGIN);
    if (STATE.stationMap[DEFAULT_DEST]) $dest.val(DEFAULT_DEST);

    // Default custom datetime input to current local time
    var now = new Date();
    $customInput.val(toDatetimeLocalValue(now));
    syncHolidayCheckboxForDate(now);

    renderLegend(data.service_types);
    updateResults();
    renderFullTable();
    startClockTimer();
  }

  function getSelectedDirectionKey(originId, destId) {
    var originSt = STATE.stationMap[originId];
    var destSt = STATE.stationMap[destId];
    if (!originSt || !destSt || originId === destId) return null;
    return destSt.order_erriadh_to_tunis > originSt.order_erriadh_to_tunis
      ? "erriadh_to_tunis"
      : "tunis_to_erriadh";
  }

  function renderFullTable() {
    if (!STATE.data) return;

    var dirKey = STATE.tableDirection;
    var dirObj = STATE.data.directions[dirKey];
    if (!dirObj) return;

    var originId = $origin.val();
    var destId = $dest.val();
    var activeDirForSelection = getSelectedDirectionKey(originId, destId);
    var highlightEndpoints = activeDirForSelection === dirKey;

    var headHtml = "<tr>" +
      '<th class="sticky-col-1">Type</th>' +
      '<th class="sticky-col-2">Train</th>';

    dirObj.station_order.forEach(function (sid) {
      var st = STATE.stationMap[sid];
      var cls = "";
      if (highlightEndpoints && sid === originId) cls = "col-origin";
      else if (highlightEndpoints && sid === destId) cls = "col-dest";
      headHtml += '<th class="' + cls + '">' +
        escapeHtml(st.name_fr) +
        '<span class="th-ar" dir="rtl" lang="ar">' + escapeHtml(st.name_ar) + "</span>" +
      "</th>";
    });
    headHtml += "</tr>";
    $fullTableHead.html(headHtml);

    var trains = dirObj.trains.filter(function (t) {
      return STATE.tableFilter === "ALL" || t.service_code === STATE.tableFilter;
    });

    var bodyHtml = "";
    trains.forEach(function (t) {
      var svcTitle = escapeHtml(t.service_label_en);
      bodyHtml += "<tr>" +
        '<td class="sticky-col-1" title="' + svcTitle + '">' +
          '<span class="svc-badge ' + serviceBadgeClass(t.service_code) + '">' + escapeHtml(t.service_code) + "</span>" +
        "</td>" +
        '<td class="sticky-col-2">' + escapeHtml(t.train_number) + "</td>";

      dirObj.station_order.forEach(function (sid) {
        var val = t.times[sid];
        var cls = [];
        var title = "";
        var label = val == null ? "—" : val;

        if (highlightEndpoints && sid === originId) cls.push("col-origin");
        else if (highlightEndpoints && sid === destId) cls.push("col-dest");

        if (val == null) {
          cls.push("cell-skip");
        } else if (t.poster_typo_overrides && t.poster_typo_overrides[sid]) {
          var ov = t.poster_typo_overrides[sid];
          cls.push("cell-typo");
          title = ' title="Poster misprint: printed ' + escapeHtml(ov.printed) + " → intended " + escapeHtml(ov.corrected) + '"';
          label += "*";
        }

        bodyHtml += '<td class="' + cls.join(" ") + '"' + title + ">" + escapeHtml(label) + "</td>";
      });

      bodyHtml += "</tr>";
    });

    $fullTableBody.html(bodyHtml);
    $tableCount.text(trains.length + " of " + dirObj.trains.length + " trains");
  }

  function renderLegend(serviceTypes) {
    var order = ["-", "A", "B", "C", "D"];
    var html = "";
    order.forEach(function (code) {
      var info = serviceTypes[code];
      if (!info) return;
      html +=
        '<div class="legend-item">' +
          '<span class="svc-badge ' + serviceBadgeClass(code) + '">' + escapeHtml(serviceShortLabel(code)) + "</span>" +
          "<div>" +
            "<strong>" + escapeHtml(info.label_fr) + "</strong>" +
            "<span>" + escapeHtml(info.label_en) + "</span>" +
          "</div>" +
        "</div>";
    });
    $legendGrid.html(html);
  }

  function startClockTimer() {
    if (STATE.tickTimer) clearInterval(STATE.tickTimer);
    STATE.tickTimer = setInterval(function () {
      if ($useCurrent.is(":checked") && STATE.data) {
        updateResults();
      }
    }, 15000);
  }

  // --- Core Search ---

  function findNextTrains(originId, destId, refDate) {
    var originSt = STATE.stationMap[originId];
    var destSt = STATE.stationMap[destId];
    if (!originSt || !destSt || originId === destId) {
      return { directionKey: null, matches: [] };
    }

    // Erriadh (1) -> Tunis (18) when destination order > origin order
    var directionKey =
      destSt.order_erriadh_to_tunis > originSt.order_erriadh_to_tunis
        ? "erriadh_to_tunis"
        : "tunis_to_erriadh";

    var dirObj = STATE.data.directions[directionKey];
    var stationOrder = dirObj.station_order;
    var startIdx = stationOrder.indexOf(originId);
    var endIdx = stationOrder.indexOf(destId);

    var refDateKey = toDateKey(refDate);
    var refMinuteOfDay = refDate.getHours() * 60 + refDate.getMinutes();

    var matches = [];

    for (var dayOffset = 0; dayOffset < MAX_LOOKAHEAD_DAYS && matches.length < MAX_RESULTS; dayOffset++) {
      var checkDate = new Date(
        refDate.getFullYear(),
        refDate.getMonth(),
        refDate.getDate() + dayOffset,
        0, 0, 0, 0
      );

      for (var i = 0; i < dirObj.trains.length; i++) {
        var train = dirObj.trains[i];

        // 1. Check day/holiday schedule
        if (!trainRunsOnDate(train, checkDate, refDateKey)) continue;

        // 2. Intended times from JSON (`times` already holds intended corrected values).
        //    Ignore train if it does not stop (`null` / "-") at either station.
        var depTime = train.times[originId];
        var arrTime = train.times[destId];
        if (!depTime || !arrTime || depTime === "-" || arrTime === "-") continue;

        var depMin = timeStrToMinutes(depTime);
        var arrMin = timeStrToMinutes(arrTime);

        // 3. Filter to trains departing at or after the reference time
        if (dayOffset === 0 && depMin < refMinuteOfDay) continue;

        var absDepDate = new Date(
          checkDate.getFullYear(),
          checkDate.getMonth(),
          checkDate.getDate(),
          Math.floor(depMin / 60),
          depMin % 60,
          0, 0
        );
        var diffMins = Math.round((absDepDate.getTime() - new Date(
          refDate.getFullYear(),
          refDate.getMonth(),
          refDate.getDate(),
          refDate.getHours(),
          refDate.getMinutes(),
          0, 0
        ).getTime()) / 60000);

        // Collect segment stops & count intermediate actual stops
        var segmentStops = [];
        var actualIntermediateStops = 0;
        var skippedIntermediateStops = 0;
        for (var sIdx = startIdx; sIdx <= endIdx; sIdx++) {
          var sid = stationOrder[sIdx];
          var stTime = train.times[sid];
          var stSkipped = !stTime || stTime === "-";
          var typoInfo =
            train.poster_typo_overrides && train.poster_typo_overrides[sid]
              ? train.poster_typo_overrides[sid]
              : null;
          segmentStops.push({
            id: sid,
            name: STATE.stationMap[sid].name_fr,
            time: stSkipped ? "—" : stTime,
            skipped: stSkipped,
            isEndpoint: sIdx === startIdx || sIdx === endIdx,
            typoInfo: typoInfo
          });
          if (sIdx > startIdx && sIdx < endIdx) {
            if (stSkipped) skippedIntermediateStops++;
            else actualIntermediateStops++;
          }
        }

        var endpointTypos = [];
        if (train.poster_typo_overrides) {
          if (train.poster_typo_overrides[originId]) {
            endpointTypos.push(
              STATE.stationMap[originId].name_fr + " printed " +
              train.poster_typo_overrides[originId].printed + " → " +
              train.poster_typo_overrides[originId].corrected
            );
          }
          if (train.poster_typo_overrides[destId]) {
            endpointTypos.push(
              STATE.stationMap[destId].name_fr + " printed " +
              train.poster_typo_overrides[destId].printed + " → " +
              train.poster_typo_overrides[destId].corrected
            );
          }
        }

        matches.push({
          train: train,
          dayOffset: dayOffset,
          dayLabel: getDayLabel(dayOffset, checkDate, refDate),
          dateObj: checkDate,
          isHolidayDay: isHolidayOnDate(checkDate, refDateKey),
          depTime: depTime,
          arrTime: arrTime,
          duration: arrMin - depMin,
          diffMins: diffMins,
          segmentStops: segmentStops,
          actualIntermediateStops: actualIntermediateStops,
          skippedIntermediateStops: skippedIntermediateStops,
          endpointTypos: endpointTypos
        });

        if (matches.length >= MAX_RESULTS) break;
      }
    }

    return {
      directionKey: directionKey,
      directionLabel: dirObj.label_fr + " (" + dirObj.label_ar + ")",
      matches: matches
    };
  }

  function updateContextChips(refDate, originId, destId, directionKey) {
    var dow = refDate.getDay();
    var isHol = $holidayCheck.is(":checked");
    var isSun = dow === 0;
    var isSat = dow === 6;

    $clockChip.text(
      ($useCurrent.is(":checked") ? "Now: " : "Selected: ") +
      formatReadableDate(refDate) + " • " + formatReadableTime(refDate)
    );

    $daytypeChip.removeClass("is-holiday is-saturday");
    if (isHol && isSat) {
      $daytypeChip.text("Saturday + Public Holiday schedule (B, -)").addClass("is-holiday");
    } else if (isHol) {
      $daytypeChip.text("Public Holiday schedule (B, D, -)").addClass("is-holiday");
    } else if (isSun) {
      $daytypeChip.text("Sunday schedule (B, D, -)").addClass("is-holiday");
    } else if (isSat) {
      $daytypeChip.text("Saturday schedule (A, -)").addClass("is-saturday");
    } else {
      $daytypeChip.text("Weekday schedule (A, C, D, -)");
    }

    if (originId === destId) {
      $directionChip.text("Select two different stations");
    } else if (directionKey) {
      var dirObj = STATE.data.directions[directionKey];
      $directionChip.text(dirObj.label_fr);
    } else {
      $directionChip.text("—");
    }
  }

  function updateResults() {
    if (!STATE.data) return;

    var originId = $origin.val();
    var destId = $dest.val();
    var refDate = getReferenceDate();

    if ($useCurrent.is(":checked")) {
      syncHolidayCheckboxForDate(refDate);
    }

    if (originId === destId) {
      updateContextChips(refDate, originId, destId, null);
      $resultsSubtitle.text("Starting and destination stations must differ.");
      $results.html(
        '<div class="card empty-state">' +
          "<strong>Same station selected</strong>" +
          "Choose a different destination station or click the swap button." +
        "</div>"
      );
      return;
    }

    var search = findNextTrains(originId, destId, refDate);
    updateContextChips(refDate, originId, destId, search.directionKey);

    var originName = STATE.stationMap[originId].name_fr;
    var destName = STATE.stationMap[destId].name_fr;

    if (search.matches.length === 0) {
      $resultsSubtitle.text(originName + " → " + destName);
      $results.html(
        '<div class="card empty-state">' +
          "<strong>No upcoming trains found</strong>" +
          "No trains stop at both " + escapeHtml(originName) + " and " + escapeHtml(destName) +
          " within the next " + MAX_LOOKAHEAD_DAYS + " days." +
        "</div>"
      );
      return;
    }

    $resultsSubtitle.text(
      originName + " → " + destName + " • showing " + search.matches.length + " next departures"
    );

    var html = "";
    search.matches.forEach(function (m, idx) {
      var t = m.train;
      var isNext = idx === 0;
      var stopsText =
        m.actualIntermediateStops === 0
          ? "Direct"
          : m.actualIntermediateStops + (m.actualIntermediateStops === 1 ? " stop" : " stops");

      var extraBadges = "";
      if (m.skippedIntermediateStops > 0) {
        extraBadges +=
          '<span class="express-badge">Express (skips ' + m.skippedIntermediateStops + ")</span>";
      }
      if (m.endpointTypos.length > 0) {
        extraBadges +=
          '<span class="typo-badge" title="' + escapeHtml(m.endpointTypos.join(" | ")) + '">Corrected time</span>';
      }

      var stopsHtml = "";
      m.segmentStops.forEach(function (st) {
        var cls = st.isEndpoint ? "is-endpoint" : st.skipped ? "is-skipped" : "";
        var titleAttr = st.typoInfo
          ? ' title="Poster misprint: printed ' + escapeHtml(st.typoInfo.printed) + " → intended " + escapeHtml(st.typoInfo.corrected) + '"'
          : "";
        var star = st.typoInfo ? "*" : "";
        stopsHtml +=
          '<li class="' + cls + '"' + titleAttr + ">" +
            "<span>" + escapeHtml(st.name) + star + "</span>" +
            '<span class="stop-time">' + escapeHtml(st.time) + "</span>" +
          "</li>";
      });

      html +=
        '<article class="train-card' + (isNext ? " is-next" : "") + '">' +
          '<div class="train-main">' +
            '<div class="train-id-col">' +
              '<div class="train-number-row">' +
                '<span class="train-num">Train ' + escapeHtml(t.train_number) + "</span>" +
                (isNext ? '<span class="next-pill">Next</span>' : "") +
              "</div>" +
              '<span class="day-tag' + (m.dayOffset > 0 ? " is-tomorrow" : "") + '">' +
                escapeHtml(m.dayLabel) + (m.isHolidayDay && m.dayOffset > 0 ? " (Hol)" : "") +
              "</span>" +
            "</div>" +

            '<div class="route-visual">' +
              '<div class="time-block">' +
                '<span class="time-val">' + escapeHtml(m.depTime) + "</span>" +
                '<span class="station-name">' + escapeHtml(originName) + "</span>" +
              "</div>" +
              '<div class="track-middle">' +
                '<span class="duration-label">' + escapeHtml(formatDuration(m.duration)) + "</span>" +
                '<div class="track-line" aria-hidden="true"></div>' +
                '<span class="stops-count">' + escapeHtml(stopsText) + "</span>" +
              "</div>" +
              '<div class="time-block end">' +
                '<span class="time-val">' + escapeHtml(m.arrTime) + "</span>" +
                '<span class="station-name">' + escapeHtml(destName) + "</span>" +
              "</div>" +
            "</div>" +

            '<div class="train-right">' +
              '<span class="countdown-pill' + (m.diffMins <= 15 ? " soon" : "") + '">' +
                escapeHtml(formatCountdown(m.diffMins)) +
              "</span>" +
              '<div class="badge-row">' +
                '<span class="svc-badge ' + serviceBadgeClass(t.service_code) + '">' +
                  escapeHtml(serviceShortLabel(t.service_code)) +
                "</span>" +
                extraBadges +
              "</div>" +
            "</div>" +
          "</div>" +

          '<div class="details-toggle-row">' +
            '<span class="svc-desc">' + escapeHtml(t.service_label_en) + "</span>" +
            '<button type="button" class="details-btn" aria-expanded="false">Show all stops ▾</button>' +
          "</div>" +

          '<div class="stops-drawer hidden">' +
            '<ul class="stops-list">' + stopsHtml + "</ul>" +
          "</div>" +
        "</article>";
    });

    $results.html(html);
  }

  // --- Events ---

  $origin.on("change", function () {
    updateResults();
    if (STATE.tableVisible) renderFullTable();
  });
  $dest.on("change", function () {
    updateResults();
    if (STATE.tableVisible) renderFullTable();
  });

  $swapBtn.on("click", function () {
    var curOrigin = $origin.val();
    var curDest = $dest.val();
    $origin.val(curDest);
    $dest.val(curOrigin);
    STATE.swapRotated = !STATE.swapRotated;
    $swapBtn.toggleClass("swapped", STATE.swapRotated);
    updateResults();
    if (STATE.tableVisible) {
      var newDir = getSelectedDirectionKey($origin.val(), $dest.val());
      if (newDir) {
        STATE.tableDirection = newDir;
        $(".dir-tab").each(function () {
          var isAct = $(this).data("dir") === newDir;
          $(this).toggleClass("active", isAct).attr("aria-selected", String(isAct));
        });
      }
      renderFullTable();
    }
  });

  // Toggle full timetable button at the top
  $toggleTableBtn.on("click", function () {
    STATE.tableVisible = !STATE.tableVisible;
    $toggleTableBtn
      .toggleClass("active", STATE.tableVisible)
      .attr("aria-expanded", String(STATE.tableVisible));
    $toggleTableBtn.find("span").text(STATE.tableVisible ? "Hide table" : "Show table");
    $fullTableSection.toggleClass("hidden", !STATE.tableVisible);

    if (STATE.tableVisible) {
      var selDir = getSelectedDirectionKey($origin.val(), $dest.val());
      if (selDir) {
        STATE.tableDirection = selDir;
        $(".dir-tab").each(function () {
          var isAct = $(this).data("dir") === selDir;
          $(this).toggleClass("active", isAct).attr("aria-selected", String(isAct));
        });
      }
      renderFullTable();
    }
  });

  // Direction tabs in full timetable
  $(".dir-tab").on("click", function () {
    var dir = $(this).data("dir");
    if (!dir || dir === STATE.tableDirection) return;
    STATE.tableDirection = dir;
    $(".dir-tab").each(function () {
      var isAct = $(this).data("dir") === dir;
      $(this).toggleClass("active", isAct).attr("aria-selected", String(isAct));
    });
    renderFullTable();
  });

  // Service-type filter pills in full timetable
  $("#table-filter-bar").on("click", ".filter-pill", function () {
    var code = String($(this).data("code"));
    STATE.tableFilter = code;
    $("#table-filter-bar .filter-pill").removeClass("active");
    $(this).addClass("active");
    renderFullTable();
  });

  $useCurrent.on("change", function () {
    var checked = $useCurrent.is(":checked");
    STATE.holidayManualOverride = false;
    if (checked) {
      $customWrap.addClass("hidden");
      syncHolidayCheckboxForDate(new Date());
    } else {
      $customInput.val(toDatetimeLocalValue(new Date()));
      $customWrap.removeClass("hidden");
      syncHolidayCheckboxForDate(getReferenceDate());
      $customInput.trigger("focus");
    }
    updateResults();
  });

  $customInput.on("input change", function () {
    STATE.holidayManualOverride = false;
    syncHolidayCheckboxForDate(getReferenceDate());
    updateResults();
  });

  $holidayCheck.on("change", function () {
    STATE.holidayManualOverride = true;
    if ($holidayCheck.is(":checked")) {
      $holidayNote.text("Manual holiday mode enabled").removeClass("hidden");
    } else {
      $holidayNote.addClass("hidden").text("");
    }
    updateResults();
  });

  // Expand/collapse intermediate stops
  $results.on("click", ".details-btn", function () {
    var $btn = $(this);
    var $drawer = $btn.closest(".train-card").find(".stops-drawer");
    var isHidden = $drawer.hasClass("hidden");
    $drawer.toggleClass("hidden", !isHidden);
    $btn.attr("aria-expanded", String(isHidden));
    $btn.text(isHidden ? "Hide stops ▴" : "Show all stops ▾");
  });

  // Manual JSON file picker fallback (for file:// opens)
  $("#json-file-input").on("change", function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      try {
        var parsed = JSON.parse(ev.target.result);
        initData(parsed);
      } catch (err) {
        $("#load-error-msg").text("Invalid JSON file: " + err.message);
        $fallback.removeClass("hidden");
      }
    };
    reader.readAsText(file, "utf-8");
  });

  // Load timetable directly from the bundled JS data file (works over both file:// and HTTP)
  // and only fall back to $.getJSON when that script isn't present.
  if (window.TIMETABLE_DATA) {
    initData(window.TIMETABLE_DATA);
  } else {
    $.getJSON(JSON_URL)
      .done(function (data) {
        initData(data);
      })
      .fail(function () {
        $resultsSubtitle.text("Waiting for JSON file…");
        $results.html(
          '<div class="card empty-state">' +
            "<strong>Timetable file not loaded yet</strong>" +
            "Use the file selector above or serve this directory over HTTP." +
          "</div>"
        );
        $fallback.removeClass("hidden");
      });
  }
});
