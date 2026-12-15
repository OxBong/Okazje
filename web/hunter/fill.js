// fills the operator's name and contact (operator.js) into the regulamin / privacy pages
(function () {
  var H = window.HUNTER || {}, each = function (c, f) { [].forEach.call(document.querySelectorAll(c), f); };
  if (H.name) each(".op-name", function (e) { e.textContent = H.name; });
  if (H.email) each(".op-mail", function (e) { e.innerHTML = ""; var a = document.createElement("a"); a.href = "mailto:" + H.email; a.textContent = H.email; e.appendChild(a); });
  if (H.city) each(".op-city", function (e) { e.textContent = ", " + H.city; });
  if (H.nip) each(".op-nip", function (e) { e.textContent = ", NIP " + H.nip; });
})();
