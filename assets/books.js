// Both formats use the same edition prices. All arithmetic is in US cents.
const estimate = document.getElementById("estimate");
const rates = {
  Standard: { base: 3999, extra: 40 },
  Premium: { base: 5999, extra: 60 }
};
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function updateEstimate() {
  const { format, edition, pages, copies } = estimate.elements;
  const rate = rates[edition.value];
  const unit = rate.base + Math.max(0, pages.valueAsNumber - 40) * rate.extra;
  document.getElementById("page-count").textContent = pages.value;
  document.getElementById("subtotal").value = usd.format(unit * Number(copies.value) / 100);

  const body = [
    "Please send me a quote for an Atlased photo book.",
    "",
    "Format: " + format.value,
    "Edition: " + edition.value,
    "Pages per book: " + pages.value,
    "Copies: " + copies.value,
    "U.S. delivery ZIP code: "
  ].join("\r\n");
  document.getElementById("quote").href =
    "mailto:getatlased@gmail.com?subject=Atlased%20photo%20book%20quote&body=" + encodeURIComponent(body);
}

estimate.addEventListener("input", updateEstimate);
window.addEventListener("pageshow", updateEstimate);
updateEstimate();
estimate.hidden = false;
