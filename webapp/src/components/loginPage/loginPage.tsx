import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import "../../style/loginPage/loginpage.css";
import Login from './login/Login'
import { IoMailOutline } from "react-icons/io5";
import { IoLockClosedOutline } from "react-icons/io5";

export default function loginPage() {
  const navigate = useNavigate();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("https://localhost:8443/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          login,
          password,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError((data && typeof data.error === "string" ? data.error : null) || "Login error");
        setLoading(false);
        return;
      }

      // successful login - check if 2FA is needed
      if (data.user?.is2faEnabled && !data.user?.twofaPassed) {
        navigate("/2fa");
      } else {
        navigate("/home");
      }
    } catch (err) {
      setError("Connection error");
      setLoading(false);
    }
  };

  return (
    <div> <h1>Transcendence</h1>
    <div className="container">
      <div className="wrapper">
        <section className="login">
          <h2>Connection</h2>
            <Login/> <br></br>

            <form onSubmit={handleSubmit}>
            {error && (
              <div style={{ color: "#ff4444", marginBottom: "1rem", fontSize: "0.9rem" }}>
                {error}
              </div>
            )}

            <div className="inputbox">
                <IoMailOutline size={20} />
                <input
                type="text"
                id="login"
                placeholder=" "
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                required
              />
              <label htmlFor="login">Login or Email</label>
            </div>
            <div className="inputbox">
                <IoLockClosedOutline size={20} />
                <input
                type="password"
                id="password"
                placeholder=" "
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <label htmlFor="password">Password</label>
            </div>
            <br></br>

            <button type="submit" disabled={loading}>
              {loading ? "Connection..." : "Connection"}
            </button>
            <div className="register">
            <br></br>
              {/*<span>New account </span>*/}
               <Link to="/register" className="switch-to-register">
                New account
               </Link>
            </div>
          </form>
        </section>
      </div>
    </div>
    </div>
  );
}
