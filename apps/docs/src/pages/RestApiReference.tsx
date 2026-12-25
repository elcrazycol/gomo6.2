import { ApiReferenceReact } from "@scalar/api-reference-react";
import "@scalar/api-reference-react/style.css";
import { Link } from "react-router-dom";

const RestApiReference = () => {
  return (
    <div style={{ background: "#08090b", minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <header
        style={{
          height: 48,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          padding: "0 18px",
          background: "#0c0e11",
          borderBottom: "1px solid #1e242b",
          fontFamily: "var(--sans)",
        }}
      >
        <Link
          to="/"
          style={{
            display: "inline-flex",
            alignItems: "baseline",
            gap: 9,
            color: "#f0f3f5",
            textDecoration: "none",
          }}
        >
          <span style={{ fontSize: "0.95rem", fontWeight: 700, letterSpacing: "-0.03em" }}>gomo6</span>
          <span
            style={{
              fontFamily: "var(--mono)",
              fontSize: 10,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: "#626d78",
              paddingLeft: 9,
              borderLeft: "1px solid #2d353f",
            }}
          >
            docs
          </span>
        </Link>
        <span style={{ color: "#8d98a4", fontSize: "0.78rem" }}>REST API Reference</span>
      </header>
      <div style={{ flex: 1, minHeight: 0, height: "calc(100vh - 48px)", overflow: "hidden" }}>
        <ApiReferenceReact
          configuration={{
            spec: { url: "/api/v1/docs/json" },
            theme: "kepler",
            layout: "modern",
          }}
        />
      </div>
    </div>
  );
};

export default RestApiReference;
