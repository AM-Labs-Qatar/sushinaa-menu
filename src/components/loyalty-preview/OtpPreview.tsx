"use client";

import { useState } from "react";

const OTP_LENGTH = 6;
const FILLED = ["4", "8", "2", "", "", ""] as const;

export function OtpPreview() {
  const [digits, setDigits] = useState<string[]>([...FILLED]);
  const focusIndex = digits.findIndex((digit) => digit === "");

  return (
    <div className="loyalty-otp-layer">
      <div className="loyalty-otp-backdrop" aria-hidden="true" />
      <section className="loyalty-otp-sheet" aria-labelledby="loyalty-otp-title">
        <span className="loyalty-otp-handle" aria-hidden="true" />
        <p className="loyalty-otp-kicker">Sushinaa rewards</p>
        <h1 id="loyalty-otp-title">Sign in with your mobile</h1>
        <p className="loyalty-otp-copy">
          We will text a 6-digit code to your Qatar number. No password and no email.
        </p>

        <label className="loyalty-otp-label" htmlFor="loyalty-otp-phone">
          Mobile number
        </label>
        <div className="qatar-phone-field loyalty-otp-phone" dir="ltr">
          <span className="qatar-phone-prefix">
            <span role="img" aria-label="Qatar flag">
              🇶🇦
            </span>{" "}
            +974
          </span>
          <input
            id="loyalty-otp-phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            defaultValue="5512 8840"
            readOnly
          />
        </div>

        <p className="loyalty-otp-label" id="loyalty-otp-code-label">
          Text code
        </p>
        <div className="loyalty-otp-boxes" role="group" aria-labelledby="loyalty-otp-code-label">
          {digits.map((digit, index) => (
            <input
              key={index}
              className={`loyalty-otp-box${index === focusIndex ? " is-active" : ""}`}
              inputMode="numeric"
              autoComplete={index === 0 ? "one-time-code" : "off"}
              maxLength={1}
              value={digit}
              aria-label={`Digit ${index + 1} of ${OTP_LENGTH}`}
              autoFocus={index === focusIndex}
              onChange={(event) => {
                const next = event.target.value.replace(/\D/g, "").slice(-1);
                setDigits((current) => current.map((value, i) => (i === index ? next : value)));
              }}
            />
          ))}
        </div>

        <p className="loyalty-otp-resend">
          <span>Resend code in 0:24</span>
          <button type="button" className="loyalty-otp-resend-link">
            Resend code
          </button>
        </p>

        <button type="button" className="checkout-primary loyalty-otp-cta">
          Verify and continue
          <span className="forward-arrow" aria-hidden="true">
            →
          </span>
        </button>
      </section>
    </div>
  );
}
