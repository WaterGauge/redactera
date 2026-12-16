# Redactera Privacy Notice

**Last Updated:** 2026-12-17  
**Effective Date:** 2026-12-05  
**Scope:** This Notice first applied to Redactera 2.1.2. The disclosures concerning automatic update checks and the trusted update mechanism apply from Redactera 2.2.0. This Notice continues to apply to subsequent software versions that continue to use it.

**Maintainer:** Jonann  
**Contact email:** jonannlei731@gmail.com

This Privacy Notice describes the data processing involved in Redactera (the “Software”) and its related document processing services, as well as the data management measures available to users.

## 1. Local document processing

The Software is designed to be local-first. By default, document reading, optical character recognition, sensitive-content search, redaction and export are performed on the user's device.

No account registration is required to use local features. The Software does not operate servers for centralized collection or storage of user documents and does not enable advertising tracking, behavioral analytics or telemetry.

In local OCR mode, document contents are not uploaded to external services as a result of recognition or redaction operations.

## 2. Processing and retention of local data

The Software processes and stores the following data on the user's device as needed for its features:

| Data category | Purpose and storage |
|---|---|
| Original documents, redaction keywords, recognition results and preview content | Used to complete document processing tasks; processed in local memory and temporary workspaces. |
| Temporary files and intermediate results | Used for document preview, recognition, redaction and export; normally cleaned up when a task ends or the Software exits normally. |
| Exported files | Saved to locations specified by the user and managed by the user. |
| Software settings and preferences | Stored in the local application settings directory for subsequent use, including OCR mode, automatic update check preferences and other user settings. |
| Legal acknowledgement records and reading-language preference | Records the acknowledgement status of the Terms of Use and Privacy Notice, as well as the user's selected legal-document reading language; stored in local application settings to avoid repeated prompts and provide the selected reading language. |
| Trusted update metadata and installer files | Signed update metadata is stored in the local application data directory to verify update information. Full update installer files are also stored there after the user initiates a download. On startup, the Software removes downloaded installer files whose versions are no greater than the currently installed version. |
| Third-party service addresses and access credentials | Used to connect to the cloud OCR service selected by the user; credentials are protected using the operating system's secure storage mechanisms. |
| Diagnostic logs | Generated when the user actively enables the relevant feature; stored locally for troubleshooting. |

The Software preserves original user documents. Some temporary files may not be cleaned up promptly due to abnormal termination, files being in use or system failures.

Uninstalling the Software preserves personal settings and access credentials by default. Users may manage or delete the relevant local data as needed.

## 3. Cloud optical character recognition

### 3.1 Enabling the feature

Cloud OCR is optional and disabled by default. Users may actively configure, authorize and enable the relevant service as needed.

**Cloud OCR takes place before redaction. Data transmitted to third-party services may contain unredacted document content, personal information, sensitive personal information, trade secrets and other confidential information.**

### 3.2 Scope of data transmission

The Software currently supports the following cloud OCR methods:

| Service | Data transmitted and purpose |
|---|---|
| PaddleOCR service | A static PDF copy containing original content and access credentials are transmitted to the service address configured by the user for OCR, task status queries and retrieval of results. The PDF copy may contain the entire document. |
| Baidu OCR | Page images requiring recognition and corresponding authentication information are transmitted to Baidu AI Cloud's OCR service to obtain recognition results. |

When a PaddleOCR service is used, recognition results may be retrieved from a download address specified by the service provider.

When users actively validate Baidu OCR access credentials, the Software transmits the API Key and Secret Key entered by the user to Baidu's authentication endpoint to verify their validity. This operation does not transmit documents, page images or redaction keywords.

### 3.3 Third-party data processing

The location, retention period, use, security measures and deletion rules for data involved in cloud OCR are determined by the service provider actually selected by the user, in accordance with its service agreements and privacy policies.

The particular PaddleOCR service provider and applicable policies depend on the service address configured by the user.

Baidu OCR service agreements and privacy policies are available at:

https://cloud.baidu.com/doc/Agreements/index.html

Before enabling cloud OCR, users should review the applicable service provider's data processing rules and choose an appropriate processing method based on the contents of their documents and their confidentiality obligations.

### 3.4 Authorization management

Users may switch to local OCR in the Software's settings at any time to stop subsequent cloud document transmissions.

Data already transmitted to third-party services is managed in accordance with the relevant service provider's rules. Requests for access, correction, deletion or other rights relating to such data may be directed to the actual service provider.

## 4. Version checks, software updates and external links

The Software's standalone desktop distribution uses GitHub and Tencent Mirror to obtain signed update metadata, official release information and update installer files. Tencent Mirror is a software distribution mirror established by the maintainer using Tencent Cloud Native Build (CNB).

Starting with Redactera 2.2.0, the standalone desktop distribution checks for updates at startup by default. Users may disable automatic checks in Settings or check manually at any time. Automatic checks begin only after the user has acknowledged the legal documents. Users can continue local document processing while updates are checked or downloaded.

When checking for updates, the Software requests signed update metadata and release information from the relevant sources. When a stable release compatible with the user's device is available, the user may choose whether to download it. The Software retrieves the full update installer and verifies its integrity only after the user initiates the download.

Windows users can confirm in the Software to quit and start the update installer. macOS users can open the downloaded installer and complete installation manually. The Software does not download or install updates without user confirmation.

To improve the availability of version checks and update downloads, the Software may select or switch between sources based on operating system region settings, version compatibility information and network connectivity. Source preference uses the region setting supplied by the operating system; the Software does not infer the user's location from their public IP address.

Version checks, retrieval of signed update metadata and downloads of update installer files involve necessary network requests. The relevant service providers may thereby obtain the user's IP address, access time and related network request information.

These operations do not transmit user documents, redaction keywords, recognition results, exported files or access credentials for cloud OCR services.

The Software's local document processing features do not depend on the network availability of these services.

When users visit official release pages, issue reporting pages or other external websites, the relevant data processing is subject to the privacy policies of the respective service providers.

The relevant service providers' privacy policies are available at:

- GitHub Privacy Statement: https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement
- Tencent Cloud Native Build Privacy Policy: https://docs.cnb.cool/en/saas/privacy.html

## 5. Feedback and contact

Users may contact the maintainer by email, through GitHub Issues or through the security reporting channel.

The maintainer may receive contact details, issue descriptions, software versions, diagnostic information and other feedback materials voluntarily provided by users for issue resolution, security maintenance and necessary communications. Such information is retained for the period necessary for those purposes.

Please do not submit real sensitive documents, access credentials, unprocessed business logs or other confidential information through public feedback channels.

## 6. Data management and personal information rights

Users may manage documents, exported results, software settings and access credentials stored locally through the Software's settings and operating system.

For personal information actually processed by the maintainer, users may contact the email address listed in this Notice to exercise rights of access, copying, correction, deletion, withdrawal of consent and other personal information rights in accordance with applicable law.

For personal information processed by third-party services, users may exercise relevant rights through the respective service providers' contact channels.

## 7. Changes to this Notice

The maintainer may update this Privacy Notice in light of changes to the Software's features, data processing methods and applicable law. Updated notices will be published through the Software or official project channels and will identify their update date, effective date and scope.

Updated notices apply according to their stated effective dates and scopes and do not retroactively alter the legal treatment of data processing that occurred before their effective dates.

## 8. Contact

Maintainer: Jonann

Email: jonannlei731@gmail.com

Project: https://github.com/WaterGauge/redactera

---

This Notice takes effect on the effective date stated above and first applies to Redactera 2.1.2. The disclosures concerning automatic startup update checks, signed update metadata and update installer files apply from Redactera 2.2.0. This Notice continues to apply to subsequent software versions that use the same Notice, until a new Privacy Notice applies according to its stated effective date and scope.
