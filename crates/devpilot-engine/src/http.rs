//! API Client : envoi d'une requête HTTP à la demande de l'utilisateur.
//! TLS toujours vérifié (magasin Windows), aucune requête automatique.

use devpilot_core::{DevPilotError, Result};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

const MAX_BODY: usize = 5 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct KeyValue {
    pub key: String,
    pub value: String,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Body {
    #[default]
    None,
    Json {
        text: String,
    },
    Text {
        text: String,
        #[serde(default)]
        content_type: Option<String>,
    },
    Form {
        fields: Vec<KeyValue>,
    },
    Multipart {
        fields: Vec<KeyValue>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Auth {
    #[default]
    None,
    Bearer {
        token: String,
    },
    Basic {
        username: String,
        password: String,
    },
    ApiKey {
        name: String,
        value: String,
        #[serde(default)]
        in_query: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<KeyValue>,
    #[serde(default)]
    pub query: Vec<KeyValue>,
    #[serde(default)]
    pub body: Body,
    #[serde(default)]
    pub auth: Auth,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default = "yes")]
    pub follow_redirects: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub size: usize,
    pub truncated: bool,
    pub duration_ms: u128,
    pub content_type: Option<String>,
}

const METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

pub async fn send(req: &HttpRequest) -> Result<HttpResponse> {
    let method = req.method.to_ascii_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(DevPilotError::InvalidConfig(format!(
            "méthode HTTP non prise en charge : {method}"
        )));
    }
    let url = url::Url::parse(req.url.trim())
        .map_err(|e| DevPilotError::InvalidConfig(format!("URL invalide : {e}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(DevPilotError::Forbidden(
            "seules les URL http(s) sont autorisées".into(),
        ));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(
            req.timeout_secs.unwrap_or(30).clamp(1, 600),
        ))
        .redirect(if req.follow_redirects {
            reqwest::redirect::Policy::limited(10)
        } else {
            reqwest::redirect::Policy::none()
        })
        .user_agent(concat!("DevPilot/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| DevPilotError::Network(e.to_string()))?;
    let mut rb = client.request(
        reqwest::Method::from_bytes(method.as_bytes()).expect("méthode validée"),
        url,
    );
    let q: Vec<(&str, &str)> = req
        .query
        .iter()
        .filter(|k| k.enabled && !k.key.is_empty())
        .map(|k| (k.key.as_str(), k.value.as_str()))
        .collect();
    if !q.is_empty() {
        rb = rb.query(&q);
    }
    for h in req
        .headers
        .iter()
        .filter(|h| h.enabled && !h.key.is_empty())
    {
        rb = rb.header(h.key.trim(), h.value.as_str());
    }
    rb = match &req.auth {
        Auth::None => rb,
        Auth::Bearer { token } => rb.bearer_auth(token),
        Auth::Basic { username, password } => rb.basic_auth(username, Some(password)),
        Auth::ApiKey {
            name,
            value,
            in_query: true,
        } => rb.query(&[(name, value)]),
        Auth::ApiKey { name, value, .. } => rb.header(name.as_str(), value.as_str()),
    };
    rb = match &req.body {
        Body::None => rb,
        Body::Json { text } => {
            if !text.trim().is_empty() {
                serde_json::from_str::<serde_json::Value>(text).map_err(|e| {
                    DevPilotError::InvalidConfig(format!("corps JSON invalide : {e}"))
                })?;
            }
            rb.header("Content-Type", "application/json")
                .body(text.clone())
        }
        Body::Text { text, content_type } => rb
            .header(
                "Content-Type",
                content_type.clone().unwrap_or_else(|| "text/plain".into()),
            )
            .body(text.clone()),
        Body::Form { fields } => {
            let f: Vec<(&str, &str)> = fields
                .iter()
                .filter(|k| k.enabled)
                .map(|k| (k.key.as_str(), k.value.as_str()))
                .collect();
            rb.form(&f)
        }
        Body::Multipart { fields } => {
            let mut form = reqwest::multipart::Form::new();
            for k in fields.iter().filter(|k| k.enabled) {
                form = form.text(k.key.clone(), k.value.clone());
            }
            rb.multipart(form)
        }
    };
    let start = Instant::now();
    let resp = rb.send().await.map_err(|e| {
        DevPilotError::Network(devpilot_security::redact(&if e.is_timeout() {
            "délai dépassé".to_string()
        } else if e.is_connect() {
            format!("connexion impossible : {e}")
        } else {
            e.to_string()
        }))
    })?;
    let status = resp.status();
    let headers: Vec<(String, String)> = resp
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("<binaire>").to_string()))
        .collect();
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| DevPilotError::Network(e.to_string()))?;
    let duration_ms = start.elapsed().as_millis();
    let size = bytes.len();
    let truncated = size > MAX_BODY;
    let slice = &bytes[..size.min(MAX_BODY)];
    let body = match std::str::from_utf8(slice) {
        Ok(s) => s.to_string(),
        Err(_)
            if content_type
                .as_deref()
                .is_some_and(|c| c.starts_with("text") || c.contains("json")) =>
        {
            String::from_utf8_lossy(slice).into_owned()
        }
        Err(_) => format!("<contenu binaire de {size} octets>"),
    };
    Ok(HttpResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
        body,
        size,
        truncated,
        duration_ms,
        content_type,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Serveur HTTP minimal local qui renvoie la requête reçue.
    async fn echo_server() -> String {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = s.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = serde_json::json!({ "raw": req }).to_string();
            let resp = format!("HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
            s.write_all(resp.as_bytes()).await.unwrap();
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn sends_json_with_auth_and_query() {
        let url = echo_server().await;
        let r = send(&HttpRequest {
            method: "post".into(),
            url: format!("{url}/api/users"),
            headers: vec![KeyValue {
                key: "X-Test".into(),
                value: "1".into(),
                enabled: true,
            }],
            query: vec![
                KeyValue {
                    key: "page".into(),
                    value: "2".into(),
                    enabled: true,
                },
                KeyValue {
                    key: "off".into(),
                    value: "x".into(),
                    enabled: false,
                },
            ],
            body: Body::Json {
                text: r#"{"nom":"Zoé"}"#.into(),
            },
            auth: Auth::Bearer {
                token: "abc".into(),
            },
            timeout_secs: Some(5),
            follow_redirects: true,
        })
        .await
        .unwrap();
        assert_eq!(r.status, 201);
        let raw = serde_json::from_str::<serde_json::Value>(&r.body).unwrap()["raw"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(raw.starts_with("POST /api/users?page=2 HTTP/1.1"), "{raw}");
        assert!(raw
            .to_ascii_lowercase()
            .contains("authorization: bearer abc"));
        assert!(raw.contains("x-test: 1"));
        assert!(raw.contains(r#"{"nom":"Zoé"}"#));
        assert!(!raw.contains("off=x"));
    }

    #[tokio::test]
    async fn rejects_invalid_input() {
        let base = HttpRequest {
            method: "GET".into(),
            url: "file:///c:/x".into(),
            headers: vec![],
            query: vec![],
            body: Body::None,
            auth: Auth::None,
            timeout_secs: None,
            follow_redirects: true,
        };
        assert!(matches!(
            send(&base).await,
            Err(DevPilotError::Forbidden(_))
        ));
        let bad = HttpRequest {
            method: "TRACE".into(),
            url: "http://localhost".into(),
            ..base.clone()
        };
        assert!(send(&bad).await.is_err());
        let json = HttpRequest {
            method: "POST".into(),
            url: "http://127.0.0.1:1".into(),
            body: Body::Json {
                text: "{oops".into(),
            },
            ..base
        };
        assert!(matches!(
            send(&json).await,
            Err(DevPilotError::InvalidConfig(_))
        ));
    }
}
