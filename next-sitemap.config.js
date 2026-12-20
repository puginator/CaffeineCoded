const siteMetadata = require("./src/utils/siteMetadata");

module.exports = {
  siteUrl: siteMetadata.siteUrl,
  generateRobotsTxt: true, // (optional)
  robotsTxtOptions: {
    policies: [
      // ponytail: Meta's crawlers were burning ~9K req / 200MB per 12h on the Hobby plan
      { userAgent: "meta-webindexer", disallow: "/" },
      { userAgent: "meta-externalagent", disallow: "/" },
      { userAgent: "*", allow: "/" },
    ],
  },
}
